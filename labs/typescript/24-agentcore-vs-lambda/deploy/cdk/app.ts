// The same trip agent on two hosts: a Lambda function and an AgentCore Runtime, with one S3 bucket for the sessions.
//
// Run `npx tsx deploy/build.ts` first, it fills the folder both hosts are made from.
// This lab doesn't deploy it for you: run `cdk synth`, read the template, and decide for yourself.
import { fileURLToPath } from 'node:url'
import { App, CfnOutput, Duration, Fn, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib'
import { CfnRuntime } from 'aws-cdk-lib/aws-bedrockagentcore'
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam'
import { Architecture, Code, Function, Runtime } from 'aws-cdk-lib/aws-lambda'
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs'
import { BlockPublicAccess, Bucket } from 'aws-cdk-lib/aws-s3'
import { Asset } from 'aws-cdk-lib/aws-s3-assets'
import type { Construct } from 'constructs'

const BUILD = fileURLToPath(new URL('../build', import.meta.url))

class TwoWays extends Stack {
  constructor(scope: Construct, id: string, { name, ...props }: StackProps & { name: string }) {
    super(scope, id, props)

    // The sessions: the conversation and the trip, for both hosts. A turn on one host can be picked up on the other.
    const bucket = new Bucket(this, 'Sessions', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ id: 'forget-old-sessions', prefix: 'sessions/', expiration: Duration.days(30) }],
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    })
    // Both hosts may ask the model. A global inference profile can send the call to any region.
    const askTheModel = new PolicyStatement({
      sid: 'AskTheModel',
      actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      resources: [
        `arn:aws:bedrock:*:${this.account}:inference-profile/global.anthropic.claude-*`,
        'arn:aws:bedrock:*::foundation-model/anthropic.claude-*',
        'arn:aws:bedrock:::foundation-model/anthropic.claude-*',
      ],
    })

    // Way one: Lambda. A copy of the function per request at a time, billed per millisecond of each request.
    const fn = new Function(this, 'Agent', {
      functionName: `${name}-lambda`,
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      handler: 'lambda.handler',
      code: Code.fromAsset(BUILD),
      memorySize: 1024,
      // A turn with a day plan can take a minute or more. Lambda allows up to 15.
      timeout: Duration.minutes(5),
      logGroup: new LogGroup(this, 'LambdaLogs', { logGroupName: `/aws/lambda/${name}-lambda`, retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
      environment: { TRIPS_BUCKET: bucket.bucketName },
    })
    fn.addToRolePolicy(askTheModel)
    bucket.grantReadWrite(fn, 'sessions/*')

    // Way two: AgentCore Runtime. The same folder, as a zip in S3, run with Node 22. No container to build.
    const code = new Asset(this, 'AgentCode', { path: BUILD })

    // The role AgentCore runs the agent as. Only AgentCore, in this account, can take it.
    const role = new Role(this, 'AgentCoreRole', {
      assumedBy: new ServicePrincipal('bedrock-agentcore.amazonaws.com', {
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
          ArnLike: { 'aws:SourceArn': `arn:aws:bedrock-agentcore:${this.region}:${this.account}:*` },
        },
      }),
    })
    role.addToPolicy(askTheModel)
    role.addToPolicy(
      new PolicyStatement({
        sid: 'Logs',
        actions: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents', 'logs:DescribeLogStreams', 'logs:DescribeLogGroups'],
        resources: [`arn:aws:logs:${this.region}:${this.account}:log-group:/aws/bedrock-agentcore/runtimes/*`],
      }),
    )
    role.addToPolicy(
      new PolicyStatement({
        sid: 'Traces',
        actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords', 'xray:GetSamplingRules', 'xray:GetSamplingTargets'],
        resources: ['*'],
      }),
    )
    role.addToPolicy(
      new PolicyStatement({
        sid: 'Metrics',
        actions: ['cloudwatch:PutMetricData'],
        resources: ['*'],
        conditions: { StringEquals: { 'cloudwatch:namespace': 'bedrock-agentcore' } },
      }),
    )
    bucket.grantReadWrite(role, 'sessions/*')
    code.grantRead(role)

    const runtime = new CfnRuntime(this, 'AgentCore', {
      agentRuntimeName: `${name.replaceAll('-', '_')}_agentcore`,
      description: 'The trip agent from lab 24, the same code as the Lambda function.',
      roleArn: role.roleArn,
      agentRuntimeArtifact: {
        codeConfiguration: {
          code: { s3: { bucket: code.s3BucketName, prefix: code.s3ObjectKey } },
          entryPoint: ['agentcore.mjs'],
          runtime: 'NODE_22',
        },
      },
      networkConfiguration: { networkMode: 'PUBLIC' },
      // POST /invocations and GET /ping on port 8080, which is what agentcore.ts serves.
      protocolConfiguration: 'HTTP',
      // V2 is the default for new runtimes, and the one prices.ts prices. Said here so it stays that way.
      platformVersion: 'V2',
      environmentVariables: { TRIPS_BUCKET: bucket.bucketName },
    })
    // The role's policies must exist before AgentCore checks the role.
    runtime.node.addDependency(role)

    new CfnOutput(this, 'LambdaFunctionName', { value: fn.functionName })
    new CfnOutput(this, 'AgentRuntimeArn', { value: runtime.attrAgentRuntimeArn })
    new CfnOutput(this, 'SessionsBucketName', { value: bucket.bucketName })
    new CfnOutput(this, 'Measure', { value: Fn.join('', ['npx tsx measure.ts --function=', fn.functionName, ' --runtime=', runtime.attrAgentRuntimeArn]) })
  }
}

const app = new App()
const name = app.node.tryGetContext('name') ?? 'trip-two-ways-ts'
new TwoWays(app, app.node.tryGetContext('stack') ?? 'TripTwoWaysTs', {
  name,
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: app.node.tryGetContext('region') ?? 'eu-north-1' },
  tags: { project: name },
})
app.synth()
