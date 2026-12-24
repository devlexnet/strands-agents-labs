"""The trip planner on AWS: a function URL, two Lambda functions, a DynamoDB table, an S3 bucket and a secret.

Run ../build.sh first, it fills the folder both functions are made from.
This lab doesn't deploy it for you: run `cdk synth`, read the template, and decide for yourself.
"""

import os

import aws_cdk as cdk
from aws_cdk import Duration, RemovalPolicy, Stack
from aws_cdk import aws_dynamodb as dynamodb
from aws_cdk import aws_iam as iam
from aws_cdk import aws_lambda as lambda_
from aws_cdk import aws_logs as logs
from aws_cdk import aws_s3 as s3
from aws_cdk import aws_secretsmanager as secretsmanager
from constructs import Construct

BUILD = os.path.join(os.path.dirname(__file__), "..", "build")


class TripPlanner(Stack):
    def __init__(self, scope: Construct, id: str, *, name: str, otlp_endpoint: str, **kwargs) -> None:
        super().__init__(scope, id, **kwargs)

        # Trips: one item per request, with its status, cost and where the document is. Gone after 30 days.
        table = dynamodb.Table(
            self,
            "Trips",
            table_name=f"{name}-trips",
            partition_key=dynamodb.Attribute(name="trip_id", type=dynamodb.AttributeType.STRING),
            billing_mode=dynamodb.BillingMode.PAY_PER_REQUEST,
            time_to_live_attribute="expires_at",
            point_in_time_recovery_specification=dynamodb.PointInTimeRecoverySpecification(point_in_time_recovery_enabled=True),
            removal_policy=RemovalPolicy.DESTROY,
        )

        # The plans and travel documents. Private: the API hands out links that work for an hour.
        bucket = s3.Bucket(
            self,
            "TripsBucket",
            block_public_access=s3.BlockPublicAccess.BLOCK_ALL,
            enforce_ssl=True,
            lifecycle_rules=[s3.LifecycleRule(id="forget-old-trips", prefix="trips/", expiration=Duration.days(30))],
        )

        # The SerpApi key for the travel server. CDK makes the secret with a random value, which SerpApi won't take.
        # Put the real key in it yourself, after the deploy. The key never goes in the template or the function's settings.
        serpapi_key = secretsmanager.Secret(
            self,
            "SerpApiKey",
            secret_name=f"{name}/serpapi-api-key",
            description="The SerpApi key for the trip planner's travel server. Set the value yourself.",
        )

        code = lambda_.Code.from_asset(BUILD)

        # The worker plans the trip: it calls Bedrock, reads the key, and writes to the table and the bucket.
        worker = lambda_.Function(
            self,
            "Worker",
            function_name=f"{name}-worker",
            runtime=lambda_.Runtime.PYTHON_3_13,
            architecture=lambda_.Architecture.ARM_64,
            handler="worker.handler",
            code=code,
            memory_size=1024,
            # A trip took 60 to 80 seconds in the lab runs. Room for a slow day, and well under Lambda's 15 minutes.
            timeout=Duration.minutes(5),
            tracing=lambda_.Tracing.ACTIVE,
            # Lambda tries a failed async call twice more by default. Each try costs money, and the user can just ask again.
            retry_attempts=0,
            log_group=logs.LogGroup(self, "WorkerLogs", log_group_name=f"/aws/lambda/{name}-worker", retention=logs.RetentionDays.TWO_WEEKS, removal_policy=RemovalPolicy.DESTROY),
            environment={
                "TRIPS_TABLE": table.table_name,
                "TRIPS_BUCKET": bucket.bucket_name,
                # Where the key is, not the key. The worker reads it when it starts.
                "SERPAPI_SECRET_ARN": serpapi_key.secret_arn,
                # Optional: an OpenTelemetry collector for the spans, like the ADOT collector or Langfuse.
                "OTEL_EXPORTER_OTLP_ENDPOINT": otlp_endpoint,
            },
        )
        worker.add_to_role_policy(
            iam.PolicyStatement(
                sid="AskTheModel",
                actions=["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
                # A global inference profile can send the call to any region, so the model is allowed everywhere.
                resources=[
                    f"arn:aws:bedrock:*:{self.account}:inference-profile/global.anthropic.claude-*",
                    "arn:aws:bedrock:*::foundation-model/anthropic.claude-*",
                    "arn:aws:bedrock:::foundation-model/anthropic.claude-*",
                ],
            )
        )
        worker.add_to_role_policy(iam.PolicyStatement(sid="TheTrip", actions=["dynamodb:GetItem", "dynamodb:UpdateItem"], resources=[table.table_arn]))
        worker.add_to_role_policy(iam.PolicyStatement(sid="TheDocument", actions=["s3:PutObject"], resources=[bucket.arn_for_objects("trips/*")]))
        # This one secret, and nothing else in Secrets Manager.
        serpapi_key.grant_read(worker)

        # The API takes the request, writes it down, starts the worker and hands out links.
        api = lambda_.Function(
            self,
            "Api",
            function_name=f"{name}-api",
            runtime=lambda_.Runtime.PYTHON_3_13,
            architecture=lambda_.Architecture.ARM_64,
            handler="api.handler",
            code=code,
            memory_size=256,
            timeout=Duration.seconds(10),
            tracing=lambda_.Tracing.ACTIVE,
            log_group=logs.LogGroup(self, "ApiLogs", log_group_name=f"/aws/lambda/{name}-api", retention=logs.RetentionDays.TWO_WEEKS, removal_policy=RemovalPolicy.DESTROY),
            environment={
                "TRIPS_TABLE": table.table_name,
                "TRIPS_BUCKET": bucket.bucket_name,
                "WORKER_FUNCTION": worker.function_name,
            },
        )
        api.add_to_role_policy(iam.PolicyStatement(sid="TheTrip", actions=["dynamodb:PutItem", "dynamodb:GetItem"], resources=[table.table_arn]))
        api.add_to_role_policy(iam.PolicyStatement(sid="StartTheWorker", actions=["lambda:InvokeFunction"], resources=[worker.function_arn]))
        # A presigned link only works if the role that signs it can read the object.
        api.add_to_role_policy(iam.PolicyStatement(sid="SignTheLink", actions=["s3:GetObject"], resources=[bucket.arn_for_objects("trips/*")]))

        # AWS_IAM: only callers with AWS credentials that are allowed to invoke the URL get in.
        url = api.add_function_url(auth_type=lambda_.FunctionUrlAuthType.AWS_IAM)

        cdk.CfnOutput(self, "ApiUrl", value=url.url, description="POST /trips to plan one, GET /trips/<trip_id> to see how it went. Requests must be signed with SigV4.")
        cdk.CfnOutput(self, "TripsTableName", value=table.table_name)
        cdk.CfnOutput(self, "TripsBucketName", value=bucket.bucket_name)
        cdk.CfnOutput(self, "SerpApiSecretName", value=serpapi_key.secret_name, description="Put your SerpApi key in this secret.")


app = cdk.App()
name = app.node.try_get_context("name") or "trip-planner"
TripPlanner(
    app,
    "TripPlanner",
    name=name,
    otlp_endpoint=app.node.try_get_context("otlp_endpoint") or "",
    # Bedrock's global inference profile works from here.
    env=cdk.Environment(account=os.environ.get("CDK_DEFAULT_ACCOUNT"), region=app.node.try_get_context("region") or "eu-north-1"),
    tags={"project": name},
)
app.synth()
