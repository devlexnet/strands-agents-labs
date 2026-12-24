// tripllm on AWS: the page in S3, the api and the worker in Lambda, trips in DynamoDB, sessions in S3,
// all behind one CloudFront distribution. The same stacks as the Python lab, in TypeScript.
//
//   browser ── CloudFront ──┬── /*      S3, the page (private, read through origin access control)
//                           └── /api/*  the api's function URL (AWS_IAM, CloudFront signs each request)
//                                         └── invokes the worker, which runs the agent with Bedrock
//
// Nothing about your account lives in this file. It reads these from the environment:
//
//   TRIPLLM_DOMAIN     optional, e.g. trips.example.com. Without it you get CloudFront's own address.
//   TRIPLLM_ZONE_ID    the Route 53 hosted zone for the domain, when TRIPLLM_DOMAIN is set
//   TRIPLLM_ZONE_NAME  that zone's name, e.g. example.com
//
// CDK bundles the code itself, with esbuild, when you synth or deploy.
import { fileURLToPath } from 'node:url'
import { App, CfnOutput, Duration, Environment, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib'
import { Certificate as AcmCertificate, CertificateValidation, type ICertificate } from 'aws-cdk-lib/aws-certificatemanager'
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  Function as CloudFrontFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  OriginRequestCookieBehavior,
  OriginRequestHeaderBehavior,
  OriginRequestPolicy,
  OriginRequestQueryStringBehavior,
  PriceClass,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront'
import { FunctionUrlOrigin, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins'
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb'
import { OpenIdConnectProvider, PolicyStatement, Role, WebIdentityPrincipal } from 'aws-cdk-lib/aws-iam'
import { Architecture, FunctionUrlAuthType, Runtime } from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction, OutputFormat, type NodejsFunctionProps } from 'aws-cdk-lib/aws-lambda-nodejs'
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs'
import { AaaaRecord, ARecord, HostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53'
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets'
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3'
import { BucketDeployment, Source } from 'aws-cdk-lib/aws-s3-deployment'
import { Secret } from 'aws-cdk-lib/aws-secretsmanager'
import type { Construct } from 'constructs'

const LAB = fileURLToPath(new URL('../..', import.meta.url))

// How long an anonymous trip is kept, here and in the api (KEEP_DAYS).
const KEEP_DAYS = 7

// ESM on Node 22. Some packages still call require(), so the bundle gets one.
const REQUIRE = "import { createRequire } from 'module'; const require = createRequire(import.meta.url);"

interface Domain {
  domain: string
  zoneId: string
  zoneName: string
}

// CloudFront only takes certificates from us-east-1, so the certificate gets a small stack of its own there.
class Certificate extends Stack {
  readonly certificate: ICertificate

  constructor(scope: Construct, id: string, { domain, zoneId, zoneName, ...props }: StackProps & Domain) {
    super(scope, id, props)
    const zone = HostedZone.fromHostedZoneAttributes(this, 'Zone', { hostedZoneId: zoneId, zoneName })
    this.certificate = new AcmCertificate(this, 'Certificate', { domainName: domain, validation: CertificateValidation.fromDns(zone) })
  }
}

// A role GitHub Actions can take to deploy, without any AWS keys stored in GitHub. See the Python lab's
// GitHubDeploy for the details of the subject. Deploy it once, by hand: `cdk deploy GitHubDeploy -c github_repo=owner/repo`.
class GitHubDeploy extends Stack {
  constructor(scope: Construct, id: string, { repo, subPrefix, ...props }: StackProps & { repo: string; subPrefix?: string }) {
    super(scope, id, props)
    const provider = new OpenIdConnectProvider(this, 'GitHub', {
      url: 'https://token.actions.githubusercontent.com',
      clientIds: ['sts.amazonaws.com'],
    })
    const role = new Role(this, 'Role', {
      roleName: 'tripllm-github-deploy',
      maxSessionDuration: Duration.hours(1),
      assumedBy: new WebIdentityPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
          'token.actions.githubusercontent.com:sub': `${subPrefix ?? `repo:${repo}`}:environment:tripllm`,
        },
      }),
    })
    role.addToPolicy(new PolicyStatement({ actions: ['sts:AssumeRole'], resources: [`arn:aws:iam::${this.account}:role/cdk-hnb659fds-*`] }))
    new CfnOutput(this, 'RoleArn', { value: role.roleArn, description: "Put this in the repository's secret AWS_DEPLOY_ROLE_ARN." })
  }
}

class TripWeb extends Stack {
  constructor(
    scope: Construct,
    id: string,
    { name, domain, certificate, ...props }: StackProps & { name: string; domain?: Domain; certificate?: ICertificate },
  ) {
    super(scope, id, props)

    // What the page shows for each trip, the daily counters, and nothing about who the visitor is.
    const table = new Table(this, 'Trips', {
      tableName: `${name}-trips`,
      partitionKey: { name: 'tripId', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expiresAt',
      removalPolicy: RemovalPolicy.DESTROY,
    })

    // The agent's sessions: the conversation and the trip file, one folder per trip. Gone a day after the trip.
    const sessions = new Bucket(this, 'Sessions', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: BucketEncryption.S3_MANAGED,
      lifecycleRules: [{ id: 'forget-old-trips', prefix: 'sessions/', expiration: Duration.days(KEEP_DAYS + 1) }],
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    })

    // The SerpApi key. CDK makes the secret with a random value, and you put the real key in after the deploy.
    const serpapiKey = new Secret(this, 'SerpApiKey', {
      secretName: `${name}/serpapi-api-key`,
      description: 'The SerpApi key for tripllm. Set the value yourself.',
    })
    // The salt for the visitor hashes. Random, and nobody needs to know it.
    const visitorSalt = new Secret(this, 'VisitorSalt', {
      secretName: `${name}/visitor-salt`,
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    })

    const limits = {
      KEEP_DAYS: String(KEEP_DAYS),
      TRIPS_PER_VISITOR_PER_DAY: '1',
      TRIPS_PER_DAY: '20',
      MESSAGES_PER_TRIP: '12',
      SEARCHES_PER_TRIP: '8',
      SEARCHES_PER_DAY: '8',
    }

    const logs = (id: string, functionName: string) =>
      new LogGroup(this, id, {
        logGroupName: `/aws/lambda/${functionName}`,
        retention: RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      })

    // Both functions are made from handlers.ts. Each gets the handler it runs.
    const node = (handler: string): Partial<NodejsFunctionProps> => ({
      entry: `${LAB}/handlers.ts`,
      handler,
      projectRoot: LAB,
      depsLockFilePath: `${LAB}/package-lock.json`,
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
    })

    const worker = new NodejsFunction(this, 'Worker', {
      ...node('workerHandler'),
      functionName: `${name}-worker`,
      memorySize: 1024,
      // A turn takes 15 to 30 seconds. The lock in the table frees a trip after 6 minutes, so a turn must end before that.
      timeout: Duration.minutes(5),
      // Lambda tries a failed async call twice more by default. That would run the turn again, outside the lock.
      retryAttempts: 0,
      logGroup: logs('WorkerLogs', `${name}-worker`),
      bundling: {
        format: OutputFormat.ESM,
        target: 'node22',
        banner: REQUIRE,
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          // The bundle is one file. The worker also needs the travel server, as JavaScript, to start as its own process.
          afterBundling: (inputDir, outputDir) => [
            `npx esbuild "${inputDir}/travel-server.ts" --bundle --platform=node --format=esm --target=node22 --banner:js="${REQUIRE}" --outfile="${outputDir}/travel-server.mjs" --log-level=warning`,
          ],
        },
      },
      environment: {
        TRIPS_TABLE: table.tableName,
        TRIPS_BUCKET: sessions.bucketName,
        // Where the key is, not the key. The worker reads it when it starts.
        SERPAPI_SECRET_ARN: serpapiKey.secretArn,
        // No npx or tsx on Lambda: the worker starts the bundled server with node itself.
        TRAVEL_SERVER: '/var/task/travel-server.mjs',
        ...limits,
      },
    })
    worker.addToRolePolicy(
      new PolicyStatement({
        sid: 'AskTheModel',
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        // A global inference profile can send the call to any region, so the model is allowed everywhere.
        resources: [
          `arn:aws:bedrock:*:${this.account}:inference-profile/global.anthropic.claude-*`,
          'arn:aws:bedrock:*::foundation-model/anthropic.claude-*',
          'arn:aws:bedrock:::foundation-model/anthropic.claude-*',
        ],
      }),
    )
    table.grantReadWriteData(worker)
    sessions.grantReadWrite(worker, 'sessions/*')
    // The session manager lists a trip's snapshots.
    worker.addToRolePolicy(new PolicyStatement({ sid: 'ListSessions', actions: ['s3:ListBucket'], resources: [sessions.bucketArn] }))
    serpapiKey.grantRead(worker)

    const api = new NodejsFunction(this, 'Api', {
      ...node('apiHandler'),
      functionName: `${name}-api`,
      memorySize: 512,
      timeout: Duration.seconds(10),
      logGroup: logs('ApiLogs', `${name}-api`),
      bundling: { format: OutputFormat.ESM, target: 'node22', banner: REQUIRE },
      environment: {
        TRIPS_TABLE: table.tableName,
        WORKER_FUNCTION: worker.functionName,
        VISITOR_SALT_SECRET_ARN: visitorSalt.secretArn,
        ...limits,
      },
    })
    table.grantReadWriteData(api)
    worker.grantInvoke(api)
    visitorSalt.grantRead(api)
    // AWS_IAM: only CloudFront, signing with origin access control, can call it. Nobody can go around the distribution.
    const apiUrl = api.addFunctionUrl({ authType: FunctionUrlAuthType.AWS_IAM })

    // The page: private bucket, read by CloudFront only.
    const site = new Bucket(this, 'Site', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    })

    // A trip's link, /trip/<id>, is the same page. The page reads the id from the address.
    const tripLinks = new CloudFrontFunction(this, 'TripLinks', {
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(
        "function handler(event) { var r = event.request; if (r.uri.startsWith('/trip/') || r.uri === '/') { r.uri = '/index.html'; } return r; }",
      ),
    })

    // The api gets the visitor's address in CloudFront-Viewer-Address, to count trips. Nothing else of theirs.
    const apiRequests = new OriginRequestPolicy(this, 'ApiRequests', {
      // x-amz-content-sha256 isn't listed: CloudFront passes it on itself when it signs the request.
      headerBehavior: OriginRequestHeaderBehavior.allowList('CloudFront-Viewer-Address', 'content-type'),
      queryStringBehavior: OriginRequestQueryStringBehavior.none(),
      cookieBehavior: OriginRequestCookieBehavior.none(),
    })

    const headers = new ResponseHeadersPolicy(this, 'Headers', {
      securityHeadersBehavior: {
        // Scripts only from this site. Inline styles are allowed: the drawings colour themselves with them.
        contentSecurityPolicy: {
          contentSecurityPolicy:
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: HeadersReferrerPolicy.NO_REFERRER, override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: false, override: true },
      },
    })

    const distribution = new Distribution(this, 'Distribution', {
      comment: `${name}: the page and its api`,
      domainNames: domain ? [domain.domain] : undefined,
      certificate,
      defaultRootObject: 'index.html',
      priceClass: PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(site),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: headers,
        functionAssociations: [{ function: tripLinks, eventType: FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        '/api/*': {
          origin: FunctionUrlOrigin.withOriginAccessControl(apiUrl),
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          originRequestPolicy: apiRequests,
          responseHeadersPolicy: headers,
        },
      },
    })

    new BucketDeployment(this, 'Page', {
      sources: [Source.asset(`${LAB}/web`)],
      destinationBucket: site,
      distribution,
      distributionPaths: ['/*'],
    })

    if (domain) {
      const zone = HostedZone.fromHostedZoneAttributes(this, 'Zone', { hostedZoneId: domain.zoneId, zoneName: domain.zoneName })
      const target = RecordTarget.fromAlias(new CloudFrontTarget(distribution))
      new ARecord(this, 'DomainARecord', { zone, recordName: domain.domain, target })
      new AaaaRecord(this, 'DomainAaaaRecord', { zone, recordName: domain.domain, target })
    }

    new CfnOutput(this, 'Url', { value: `https://${domain?.domain ?? distribution.distributionDomainName}` })
    new CfnOutput(this, 'SerpApiSecretName', { value: serpapiKey.secretName, description: 'Put your SerpApi key in this secret.' })
  }
}

const app = new App()
const name: string = app.node.tryGetContext('name') ?? 'tripllm'
const env: Environment = { account: process.env.CDK_DEFAULT_ACCOUNT, region: app.node.tryGetContext('region') ?? 'eu-north-1' }
const tags = { project: name }
const { TRIPLLM_DOMAIN, TRIPLLM_ZONE_ID, TRIPLLM_ZONE_NAME } = process.env
if (TRIPLLM_DOMAIN && !(TRIPLLM_ZONE_ID && TRIPLLM_ZONE_NAME))
  throw new Error('TRIPLLM_DOMAIN needs TRIPLLM_ZONE_ID and TRIPLLM_ZONE_NAME too.')
const domain = TRIPLLM_DOMAIN ? { domain: TRIPLLM_DOMAIN, zoneId: TRIPLLM_ZONE_ID!, zoneName: TRIPLLM_ZONE_NAME! } : undefined

const certificate = domain
  ? new Certificate(app, 'TripWebCertificate', {
      ...domain,
      env: { account: env.account, region: 'us-east-1' },
      crossRegionReferences: true,
      tags,
    }).certificate
  : undefined

new TripWeb(app, 'TripWeb', { name, domain, certificate, env, crossRegionReferences: true, tags })
// Only when asked for: the role for GitHub Actions.
if (app.node.tryGetContext('github_repo')) {
  new GitHubDeploy(app, 'GitHubDeploy', {
    repo: app.node.tryGetContext('github_repo'),
    subPrefix: app.node.tryGetContext('github_sub_prefix'),
    env,
    tags,
  })
}

app.synth()
