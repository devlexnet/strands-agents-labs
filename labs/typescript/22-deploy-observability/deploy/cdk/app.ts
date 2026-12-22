// The trip planner on AWS: a function URL, three Lambda functions, a DynamoDB table, an S3 bucket and a secret.
// This lab doesn't deploy it for you: run `cdk synth`, read the template, and decide for yourself.
import { fileURLToPath } from 'node:url'
import { App, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib'
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb'
import { PolicyStatement } from 'aws-cdk-lib/aws-iam'
import { Architecture, Code, Function, FunctionUrlAuthType, Runtime, Tracing } from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction, OutputFormat, type NodejsFunctionProps } from 'aws-cdk-lib/aws-lambda-nodejs'
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs'
import { BlockPublicAccess, Bucket } from 'aws-cdk-lib/aws-s3'
import { Secret } from 'aws-cdk-lib/aws-secretsmanager'
import type { Construct } from 'constructs'

const LAB = fileURLToPath(new URL('../..', import.meta.url))

// ESM on Node 22. Some packages still call require(), so the bundle gets one.
const REQUIRE = "import { createRequire } from 'module'; const require = createRequire(import.meta.url);"

class TripPlanner extends Stack {
  constructor(scope: Construct, id: string, { name, otlpEndpoint, ...props }: StackProps & { name: string; otlpEndpoint: string }) {
    super(scope, id, props)

    // Trips: one item per request, with its status, cost and where the document is. Gone after 30 days.
    const table = new Table(this, 'Trips', {
      tableName: `${name}-trips`,
      partitionKey: { name: 'tripId', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expiresAt',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.DESTROY,
    })

    // The plans and travel documents. Private: the API hands out links that work for an hour.
    const bucket = new Bucket(this, 'TripsBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ id: 'forget-old-trips', prefix: 'trips/', expiration: Duration.days(30) }],
    })

    // The SerpApi key for the travel server. CDK makes the secret with a random value, which SerpApi won't take.
    // Put the real key in it yourself, after the deploy. The key never goes in the template or the function's settings.
    const serpapiKey = new Secret(this, 'SerpApiKey', {
      secretName: `${name}/serpapi-api-key`,
      description: "The SerpApi key for the trip planner's travel server. Set the value yourself.",
    })

    const logs = (id: string, functionName: string) =>
      new LogGroup(this, id, { logGroupName: `/aws/lambda/${functionName}`, retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY })

    const node = (entry: string): Partial<NodejsFunctionProps> => ({
      entry: `${LAB}/deploy/${entry}`,
      projectRoot: LAB,
      depsLockFilePath: `${LAB}/package-lock.json`,
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      tracing: Tracing.ACTIVE,
    })

    // The Python script that turns a plan into the travel document. Lambda's Node runtime has no Python, so it gets its own function.
    const document = new Function(this, 'Document', {
      functionName: `${name}-document`,
      runtime: Runtime.PYTHON_3_13,
      architecture: Architecture.ARM_64,
      handler: 'handler.handler',
      code: Code.fromAsset(`${LAB}/deploy/document`),
      memorySize: 512,
      timeout: Duration.seconds(90),
      tracing: Tracing.ACTIVE,
      logGroup: logs('DocumentLogs', `${name}-document`),
    })

    // The worker plans the trip: it calls Bedrock, reads the key, and writes to the table and the bucket.
    const worker = new NodejsFunction(this, 'Worker', {
      ...node('worker.ts'),
      functionName: `${name}-worker`,
      memorySize: 1024,
      // A trip took 60 to 80 seconds in the lab runs. Room for a slow day, and well under Lambda's 15 minutes.
      timeout: Duration.minutes(5),
      // Lambda tries a failed async call twice more by default. Each try costs money, and the user can just ask again.
      retryAttempts: 0,
      logGroup: logs('WorkerLogs', `${name}-worker`),
      bundling: {
        format: OutputFormat.ESM,
        target: 'node22',
        banner: REQUIRE,
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          // The bundle is one file. The worker also needs the travel server, as JavaScript, and the guide's skills.
          afterBundling: (inputDir, outputDir) => [
            `npx esbuild "${inputDir}/travel-server.ts" --bundle --platform=node --format=esm --target=node22 --banner:js="${REQUIRE}" --outfile="${outputDir}/travel-server.mjs" --log-level=warning`,
            `cp -R "${inputDir}/skills" "${outputDir}/skills"`,
          ],
        },
      },
      environment: {
        TRIPS_TABLE: table.tableName,
        TRIPS_BUCKET: bucket.bucketName,
        DOCUMENT_FUNCTION: document.functionName,
        // Where the key is, not the key. The worker reads it when it starts.
        SERPAPI_SECRET_ARN: serpapiKey.secretArn,
        // No npx or tsx on Lambda: the worker starts the bundled server with node itself.
        TRAVEL_SERVER: '/var/task/travel-server.mjs',
        // Only /tmp can be written to.
        PRICES_CACHE: '/tmp/prices.json',
        // Optional: an OpenTelemetry collector for the spans, like the ADOT collector or Langfuse.
        OTEL_EXPORTER_OTLP_ENDPOINT: otlpEndpoint,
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
    worker.addToRolePolicy(new PolicyStatement({ sid: 'TheTrip', actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'], resources: [table.tableArn] }))
    worker.addToRolePolicy(new PolicyStatement({ sid: 'TheDocument', actions: ['s3:PutObject'], resources: [bucket.arnForObjects('trips/*')] }))
    // This one secret, and nothing else in Secrets Manager.
    serpapiKey.grantRead(worker)
    document.grantInvoke(worker)

    // The API takes the request, writes it down, starts the worker and hands out links.
    const api = new NodejsFunction(this, 'Api', {
      ...node('api.ts'),
      functionName: `${name}-api`,
      memorySize: 256,
      timeout: Duration.seconds(10),
      logGroup: logs('ApiLogs', `${name}-api`),
      bundling: { format: OutputFormat.ESM, target: 'node22', banner: REQUIRE },
      environment: { TRIPS_TABLE: table.tableName, TRIPS_BUCKET: bucket.bucketName, WORKER_FUNCTION: worker.functionName },
    })
    api.addToRolePolicy(new PolicyStatement({ sid: 'TheTrip', actions: ['dynamodb:PutItem', 'dynamodb:GetItem'], resources: [table.tableArn] }))
    api.addToRolePolicy(new PolicyStatement({ sid: 'StartTheWorker', actions: ['lambda:InvokeFunction'], resources: [worker.functionArn] }))
    // A presigned link only works if the role that signs it can read the object.
    api.addToRolePolicy(new PolicyStatement({ sid: 'SignTheLink', actions: ['s3:GetObject'], resources: [bucket.arnForObjects('trips/*')] }))

    // AWS_IAM: only callers with AWS credentials that are allowed to invoke the URL get in.
    const url = api.addFunctionUrl({ authType: FunctionUrlAuthType.AWS_IAM })

    new CfnOutput(this, 'ApiUrl', { value: url.url, description: 'POST /trips to plan one, GET /trips/<tripId> to see how it went. Requests must be signed with SigV4.' })
    new CfnOutput(this, 'TripsTableName', { value: table.tableName })
    new CfnOutput(this, 'TripsBucketName', { value: bucket.bucketName })
    new CfnOutput(this, 'SerpApiSecretName', { value: serpapiKey.secretName, description: 'Put your SerpApi key in this secret.' })
  }
}

const app = new App()
const name = app.node.tryGetContext('name') ?? 'trip-planner'
new TripPlanner(app, 'TripPlanner', {
  name,
  otlpEndpoint: app.node.tryGetContext('otlp_endpoint') ?? '',
  // Bedrock's global inference profile works from here.
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: app.node.tryGetContext('region') ?? 'eu-north-1' },
  tags: { project: name },
})
app.synth()
