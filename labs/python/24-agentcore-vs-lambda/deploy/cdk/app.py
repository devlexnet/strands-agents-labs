"""The same trip agent on two hosts: a Lambda function and an AgentCore Runtime, with one S3 bucket for the sessions.

Run ../build.sh first, it fills the folder both hosts are made from.
This lab doesn't deploy it for you: run `cdk synth`, read the template, and decide for yourself.
"""

import os

import aws_cdk as cdk
from aws_cdk import Duration, RemovalPolicy, Stack
from aws_cdk import aws_bedrockagentcore as agentcore
from aws_cdk import aws_iam as iam
from aws_cdk import aws_lambda as lambda_
from aws_cdk import aws_logs as logs
from aws_cdk import aws_s3 as s3
from aws_cdk import aws_s3_assets as s3_assets
from constructs import Construct

BUILD = os.path.join(os.path.dirname(__file__), "..", "build")

# Both hosts may ask the model. A global inference profile can send the call to any region.
MODEL_RESOURCES = [
    "arn:aws:bedrock:*:{account}:inference-profile/global.anthropic.claude-*",
    "arn:aws:bedrock:*::foundation-model/anthropic.claude-*",
    "arn:aws:bedrock:::foundation-model/anthropic.claude-*",
]


class TwoWays(Stack):
    def __init__(self, scope: Construct, id: str, *, name: str, **kwargs) -> None:
        super().__init__(scope, id, **kwargs)

        # The sessions: the conversation and the trip, for both hosts. A turn on one host can be picked up on the other.
        bucket = s3.Bucket(
            self,
            "Sessions",
            block_public_access=s3.BlockPublicAccess.BLOCK_ALL,
            enforce_ssl=True,
            lifecycle_rules=[s3.LifecycleRule(id="forget-old-sessions", prefix="sessions/", expiration=Duration.days(30))],
            removal_policy=RemovalPolicy.DESTROY,
            auto_delete_objects=True,
        )
        ask_the_model = iam.PolicyStatement(
            sid="AskTheModel",
            actions=["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
            resources=[resource.format(account=self.account) for resource in MODEL_RESOURCES],
        )

        # Way one: Lambda. A copy of the function per request at a time, billed per millisecond of each request.
        function = lambda_.Function(
            self,
            "Agent",
            function_name=f"{name}-lambda",
            runtime=lambda_.Runtime.PYTHON_3_13,
            architecture=lambda_.Architecture.ARM_64,
            handler="lambda_handler.handler",
            code=lambda_.Code.from_asset(BUILD),
            memory_size=1024,
            # A turn with a day plan can take a minute or more. Lambda allows up to 15.
            timeout=Duration.minutes(5),
            log_group=logs.LogGroup(self, "LambdaLogs", log_group_name=f"/aws/lambda/{name}-lambda", retention=logs.RetentionDays.TWO_WEEKS, removal_policy=RemovalPolicy.DESTROY),
            environment={"TRIPS_BUCKET": bucket.bucket_name},
        )
        function.add_to_role_policy(ask_the_model)
        bucket.grant_read_write(function, "sessions/*")

        # Way two: AgentCore Runtime. The same folder, as a zip in S3, run with Python 3.13. No container to build.
        code = s3_assets.Asset(self, "AgentCode", path=BUILD)

        runtime_name = f"{name.replace('-', '_')}_agentcore"
        # The role AgentCore runs the agent as. Only AgentCore, in this account, for this runtime, can take it.
        role = iam.Role(
            self,
            "AgentCoreRole",
            assumed_by=iam.ServicePrincipal(
                "bedrock-agentcore.amazonaws.com",
                conditions={
                    "StringEquals": {"aws:SourceAccount": self.account},
                    "ArnLike": {"aws:SourceArn": f"arn:aws:bedrock-agentcore:{self.region}:{self.account}:*"},
                },
            ),
        )
        role.add_to_policy(ask_the_model)
        role.add_to_policy(
            iam.PolicyStatement(
                sid="Logs",
                actions=["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams", "logs:DescribeLogGroups"],
                resources=[f"arn:aws:logs:{self.region}:{self.account}:log-group:/aws/bedrock-agentcore/runtimes/*"],
            )
        )
        role.add_to_policy(
            iam.PolicyStatement(
                sid="Traces",
                actions=["xray:PutTraceSegments", "xray:PutTelemetryRecords", "xray:GetSamplingRules", "xray:GetSamplingTargets"],
                resources=["*"],
            )
        )
        role.add_to_policy(
            iam.PolicyStatement(
                sid="Metrics",
                actions=["cloudwatch:PutMetricData"],
                resources=["*"],
                conditions={"StringEquals": {"cloudwatch:namespace": "bedrock-agentcore"}},
            )
        )
        bucket.grant_read_write(role, "sessions/*")
        code.grant_read(role)

        runtime = agentcore.CfnRuntime(
            self,
            "AgentCore",
            agent_runtime_name=runtime_name,
            description="The trip agent from lab 24, the same code as the Lambda function.",
            role_arn=role.role_arn,
            agent_runtime_artifact=agentcore.CfnRuntime.AgentRuntimeArtifactProperty(
                code_configuration=agentcore.CfnRuntime.CodeConfigurationProperty(
                    code=agentcore.CfnRuntime.CodeProperty(
                        s3=agentcore.CfnRuntime.S3LocationProperty(bucket=code.s3_bucket_name, prefix=code.s3_object_key),
                    ),
                    entry_point=["agentcore_app.py"],
                    runtime="PYTHON_3_13",
                ),
            ),
            network_configuration=agentcore.CfnRuntime.NetworkConfigurationProperty(network_mode="PUBLIC"),
            # POST /invocations and GET /ping on port 8080, which is what BedrockAgentCoreApp serves.
            protocol_configuration="HTTP",
            # V2 is the default for new runtimes, and the one prices.py prices. Said here so it stays that way.
            platform_version="V2",
            environment_variables={"TRIPS_BUCKET": bucket.bucket_name},
        )
        # The role's policies must exist before AgentCore checks the role.
        runtime.node.add_dependency(role)

        cdk.CfnOutput(self, "LambdaFunctionName", value=function.function_name)
        cdk.CfnOutput(self, "AgentRuntimeArn", value=runtime.attr_agent_runtime_arn)
        cdk.CfnOutput(self, "SessionsBucketName", value=bucket.bucket_name)
        cdk.CfnOutput(self, "Measure", value=cdk.Fn.join("", ["python measure.py --function=", function.function_name, " --runtime=", runtime.attr_agent_runtime_arn]))


app = cdk.App()
name = app.node.try_get_context("name") or "trip-two-ways"
TwoWays(
    app,
    app.node.try_get_context("stack") or "TripTwoWays",
    name=name,
    env=cdk.Environment(account=os.environ.get("CDK_DEFAULT_ACCOUNT"), region=app.node.try_get_context("region") or "eu-north-1"),
    tags={"project": name},
)
app.synth()
