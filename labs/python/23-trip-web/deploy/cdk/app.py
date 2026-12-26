"""tripllm on AWS: the page in S3, the api and the worker in Lambda, trips in DynamoDB, sessions in S3,
all behind one CloudFront distribution.

    browser ── CloudFront ──┬── /*      S3, the page (private, read through origin access control)
                            └── /api/*  the api's function URL (AWS_IAM, CloudFront signs each request)
                                          └── invokes the worker, which runs the agent with Bedrock

Nothing about your account lives in this file. It reads these from the environment:

    TRIPLLM_DOMAIN     optional, e.g. trips.example.com. Without it you get CloudFront's own address.
    TRIPLLM_ZONE_ID    the Route 53 hosted zone for the domain, when TRIPLLM_DOMAIN is set
    TRIPLLM_ZONE_NAME  that zone's name, e.g. example.com

Run ../build.sh first. It fills the folder both functions are made from.
"""

import os

import aws_cdk as cdk
from aws_cdk import Duration, RemovalPolicy, Stack
from aws_cdk import aws_certificatemanager as acm
from aws_cdk import aws_cloudfront as cloudfront
from aws_cdk import aws_cloudfront_origins as origins
from aws_cdk import aws_dynamodb as dynamodb
from aws_cdk import aws_iam as iam
from aws_cdk import aws_lambda as lambda_
from aws_cdk import aws_logs as logs
from aws_cdk import aws_route53 as route53
from aws_cdk import aws_route53_targets as targets
from aws_cdk import aws_s3 as s3
from aws_cdk import aws_s3_deployment as s3deploy
from aws_cdk import aws_secretsmanager as secretsmanager
from constructs import Construct

HERE = os.path.dirname(__file__)
BUILD = os.path.join(HERE, "..", "build")
WEB = os.path.join(HERE, "..", "..", "web")

# How long an anonymous trip is kept, here and in the api (KEEP_DAYS).
KEEP_DAYS = 7


class Certificate(Stack):
    """CloudFront only takes certificates from us-east-1, so the certificate gets a small stack of its own there."""

    def __init__(self, scope: Construct, id: str, *, domain: str, zone_id: str, zone_name: str, **kwargs) -> None:
        super().__init__(scope, id, **kwargs)
        zone = route53.HostedZone.from_hosted_zone_attributes(self, "Zone", hosted_zone_id=zone_id, zone_name=zone_name)
        self.certificate = acm.Certificate(self, "Certificate", domain_name=domain, validation=acm.CertificateValidation.from_dns(zone))


class GitHubDeploy(Stack):
    """A role GitHub Actions can take to deploy, without any AWS keys stored in GitHub.

    GitHub proves who it is with a short-lived OIDC token. The role only trusts this repository, from its main
    branch, in the tripllm environment, and all it may do is take CDK's own deploy roles. Deploy it once,
    by hand: `cdk deploy GitHubDeploy -c github_repo=owner/repo`.

    Newer repositories get tokens whose subject names the owner and repository by id too, like
    `repo:owner@123/repo@456`, so a renamed or recreated repository can't take the role. Look it up with
    `gh api repos/owner/repo/actions/oidc/customization/sub` (the sub_claim_prefix field) and pass it as
    `-c github_sub_prefix=...`.
    """

    def __init__(self, scope: Construct, id: str, *, repo: str, sub_prefix: str | None = None, **kwargs) -> None:
        super().__init__(scope, id, **kwargs)
        provider = iam.OpenIdConnectProvider(self, "GitHub", url="https://token.actions.githubusercontent.com", client_ids=["sts.amazonaws.com"])
        role = iam.Role(
            self,
            "Role",
            role_name="tripllm-github-deploy",
            max_session_duration=Duration.hours(1),
            assumed_by=iam.WebIdentityPrincipal(
                provider.open_id_connect_provider_arn,
                conditions={
                    "StringEquals": {
                        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
                        "token.actions.githubusercontent.com:sub": f"{sub_prefix or 'repo:' + repo}:environment:tripllm",
                    },
                },
            ),
        )
        role.add_to_policy(iam.PolicyStatement(actions=["sts:AssumeRole"], resources=[f"arn:aws:iam::{self.account}:role/cdk-hnb659fds-*"]))
        cdk.CfnOutput(self, "RoleArn", value=role.role_arn, description="Put this in the repository's secret AWS_DEPLOY_ROLE_ARN.")


class TripWeb(Stack):
    def __init__(self, scope: Construct, id: str, *, name: str, domain: str | None, zone_id: str | None, zone_name: str | None, certificate: acm.ICertificate | None, **kwargs) -> None:
        super().__init__(scope, id, **kwargs)

        # What the page shows for each trip, the daily counters, and nothing about who the visitor is.
        table = dynamodb.Table(
            self,
            "Trips",
            table_name=f"{name}-trips",
            partition_key=dynamodb.Attribute(name="trip_id", type=dynamodb.AttributeType.STRING),
            billing_mode=dynamodb.BillingMode.PAY_PER_REQUEST,
            time_to_live_attribute="expires_at",
            removal_policy=RemovalPolicy.DESTROY,
        )

        # The agent's sessions: the conversation and the trip file, one folder per trip. Gone a day after the trip.
        sessions = s3.Bucket(
            self,
            "Sessions",
            block_public_access=s3.BlockPublicAccess.BLOCK_ALL,
            enforce_ssl=True,
            encryption=s3.BucketEncryption.S3_MANAGED,
            lifecycle_rules=[s3.LifecycleRule(id="forget-old-trips", prefix="sessions/", expiration=Duration.days(KEEP_DAYS + 1))],
            removal_policy=RemovalPolicy.DESTROY,
            auto_delete_objects=True,
        )

        # The SerpApi key. CDK makes the secret with a random value, and you put the real key in after the deploy.
        serpapi_key = secretsmanager.Secret(self, "SerpApiKey", secret_name=f"{name}/serpapi-api-key", description="The SerpApi key for tripllm. Set the value yourself.")
        # The Claude API key, made and filled in the same way. Until it holds a real key, the Claude API turns the planner
        # away, and the planner falls back to Bedrock.
        claude_key = secretsmanager.Secret(self, "ClaudeApiKey", secret_name=f"{name}/anthropic-api-key", description="The Claude API key for tripllm. Set the value yourself.")
        # The salt for the visitor hashes. Random, and nobody needs to know it.
        visitor_salt = secretsmanager.Secret(
            self,
            "VisitorSalt",
            secret_name=f"{name}/visitor-salt",
            generate_secret_string=secretsmanager.SecretStringGenerator(password_length=48, exclude_punctuation=True),
        )

        code = lambda_.Code.from_asset(BUILD)
        limits = {
            "KEEP_DAYS": str(KEEP_DAYS),
            "TRIPS_PER_VISITOR_PER_DAY": "1",
            "TRIPS_PER_DAY": "20",
            "MESSAGES_PER_TRIP": "12",
            "SEARCHES_PER_TRIP": "8",
            "SEARCHES_PER_DAY": "8",
        }

        worker = lambda_.Function(
            self,
            "Worker",
            function_name=f"{name}-worker",
            runtime=lambda_.Runtime.PYTHON_3_13,
            architecture=lambda_.Architecture.ARM_64,
            handler="handlers.worker_handler",
            code=code,
            memory_size=1024,
            # A turn takes 15 to 30 seconds. The lock in the table frees a trip after 6 minutes, so a turn must end before that.
            timeout=Duration.minutes(5),
            # Lambda tries a failed async call twice more by default. That would run the turn again, outside the lock.
            retry_attempts=0,
            log_group=logs.LogGroup(self, "WorkerLogs", log_group_name=f"/aws/lambda/{name}-worker", retention=logs.RetentionDays.TWO_WEEKS, removal_policy=RemovalPolicy.DESTROY),
            environment={
                "TRIPS_TABLE": table.table_name,
                "TRIPS_BUCKET": sessions.bucket_name,
                # Where the key is, not the key. The worker reads it when it starts.
                "SERPAPI_SECRET_ARN": serpapi_key.secret_arn,
                "ANTHROPIC_SECRET_ARN": claude_key.secret_arn,
                **limits,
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
        table.grant_read_write_data(worker)
        sessions.grant_read_write(worker, "sessions/*")
        # The session manager lists a trip's snapshots.
        worker.add_to_role_policy(iam.PolicyStatement(sid="ListSessions", actions=["s3:ListBucket"], resources=[sessions.bucket_arn]))
        serpapi_key.grant_read(worker)
        claude_key.grant_read(worker)

        api = lambda_.Function(
            self,
            "Api",
            function_name=f"{name}-api",
            runtime=lambda_.Runtime.PYTHON_3_13,
            architecture=lambda_.Architecture.ARM_64,
            handler="handlers.api_handler",
            code=code,
            memory_size=512,
            timeout=Duration.seconds(10),
            log_group=logs.LogGroup(self, "ApiLogs", log_group_name=f"/aws/lambda/{name}-api", retention=logs.RetentionDays.TWO_WEEKS, removal_policy=RemovalPolicy.DESTROY),
            environment={
                "TRIPS_TABLE": table.table_name,
                "WORKER_FUNCTION": worker.function_name,
                "VISITOR_SALT_SECRET_ARN": visitor_salt.secret_arn,
                **limits,
            },
        )
        table.grant_read_write_data(api)
        worker.grant_invoke(api)
        visitor_salt.grant_read(api)
        # AWS_IAM: only CloudFront, signing with origin access control, can call it. Nobody can go around the distribution.
        api_url = api.add_function_url(auth_type=lambda_.FunctionUrlAuthType.AWS_IAM)

        # The page: private bucket, read by CloudFront only.
        site = s3.Bucket(
            self,
            "Site",
            block_public_access=s3.BlockPublicAccess.BLOCK_ALL,
            enforce_ssl=True,
            removal_policy=RemovalPolicy.DESTROY,
            auto_delete_objects=True,
        )

        # A trip's link, /trip/<id>, is the same page. The page reads the id from the address.
        trip_links = cloudfront.Function(
            self,
            "TripLinks",
            runtime=cloudfront.FunctionRuntime.JS_2_0,
            code=cloudfront.FunctionCode.from_inline(
                "function handler(event) { var r = event.request; if (r.uri.startsWith('/trip/') || r.uri === '/') { r.uri = '/index.html'; } return r; }"
            ),
        )

        # The api gets the visitor's address in CloudFront-Viewer-Address, to count trips. Nothing else of theirs.
        api_requests = cloudfront.OriginRequestPolicy(
            self,
            "ApiRequests",
            # x-amz-content-sha256 isn't listed: CloudFront passes it on itself when it signs the request.
            header_behavior=cloudfront.OriginRequestHeaderBehavior.allow_list("CloudFront-Viewer-Address", "content-type"),
            query_string_behavior=cloudfront.OriginRequestQueryStringBehavior.none(),
            cookie_behavior=cloudfront.OriginRequestCookieBehavior.none(),
        )

        headers = cloudfront.ResponseHeadersPolicy(
            self,
            "Headers",
            security_headers_behavior=cloudfront.ResponseSecurityHeadersBehavior(
                # Scripts only from this site. Inline styles are allowed: the drawings colour themselves with them.
                content_security_policy=cloudfront.ResponseHeadersContentSecurityPolicy(
                    content_security_policy="default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
                    override=True,
                ),
                content_type_options=cloudfront.ResponseHeadersContentTypeOptions(override=True),
                frame_options=cloudfront.ResponseHeadersFrameOptions(frame_option=cloudfront.HeadersFrameOption.DENY, override=True),
                referrer_policy=cloudfront.ResponseHeadersReferrerPolicy(referrer_policy=cloudfront.HeadersReferrerPolicy.NO_REFERRER, override=True),
                strict_transport_security=cloudfront.ResponseHeadersStrictTransportSecurity(access_control_max_age=Duration.days(365), include_subdomains=False, override=True),
            ),
        )

        distribution = cloudfront.Distribution(
            self,
            "Distribution",
            comment=f"{name}: the page and its api",
            domain_names=[domain] if domain else None,
            certificate=certificate,
            default_root_object="index.html",
            price_class=cloudfront.PriceClass.PRICE_CLASS_100,
            default_behavior=cloudfront.BehaviorOptions(
                origin=origins.S3BucketOrigin.with_origin_access_control(site),
                viewer_protocol_policy=cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
                response_headers_policy=headers,
                function_associations=[cloudfront.FunctionAssociation(function=trip_links, event_type=cloudfront.FunctionEventType.VIEWER_REQUEST)],
            ),
            additional_behaviors={
                "/api/*": cloudfront.BehaviorOptions(
                    origin=origins.FunctionUrlOrigin.with_origin_access_control(api_url),
                    viewer_protocol_policy=cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
                    allowed_methods=cloudfront.AllowedMethods.ALLOW_ALL,
                    cache_policy=cloudfront.CachePolicy.CACHING_DISABLED,
                    origin_request_policy=api_requests,
                    response_headers_policy=headers,
                ),
            },
        )

        s3deploy.BucketDeployment(
            self,
            "Page",
            sources=[s3deploy.Source.asset(WEB)],
            destination_bucket=site,
            distribution=distribution,
            distribution_paths=["/*"],
        )

        if domain:
            zone = route53.HostedZone.from_hosted_zone_attributes(self, "Zone", hosted_zone_id=zone_id, zone_name=zone_name)
            for record in (route53.ARecord, route53.AaaaRecord):
                record(self, f"Domain{record.__name__}", zone=zone, record_name=domain, target=route53.RecordTarget.from_alias(targets.CloudFrontTarget(distribution)))

        cdk.CfnOutput(self, "Url", value=f"https://{domain or distribution.distribution_domain_name}")
        cdk.CfnOutput(self, "SerpApiSecretName", value=serpapi_key.secret_name, description="Put your SerpApi key in this secret.")
        cdk.CfnOutput(self, "ClaudeApiSecretName", value=claude_key.secret_name, description="Put your Claude API key in this secret.")


app = cdk.App()
name = app.node.try_get_context("name") or "tripllm"
env = {"account": os.environ.get("CDK_DEFAULT_ACCOUNT"), "region": app.node.try_get_context("region") or "eu-north-1"}
domain = os.environ.get("TRIPLLM_DOMAIN") or None
zone_id = os.environ.get("TRIPLLM_ZONE_ID") if domain else None
zone_name = os.environ.get("TRIPLLM_ZONE_NAME") if domain else None
if domain and not (zone_id and zone_name):
    raise SystemExit("TRIPLLM_DOMAIN needs TRIPLLM_ZONE_ID and TRIPLLM_ZONE_NAME too.")

certificate = None
if domain:
    certificate = Certificate(
        app, "TripWebCertificate", domain=domain, zone_id=zone_id, zone_name=zone_name,
        env=cdk.Environment(account=env["account"], region="us-east-1"), cross_region_references=True, tags={"project": name},
    ).certificate

TripWeb(
    app, "TripWeb", name=name, domain=domain, zone_id=zone_id, zone_name=zone_name, certificate=certificate,
    env=cdk.Environment(**env), cross_region_references=True, tags={"project": name},
)
# Only when asked for: the role for GitHub Actions.
if app.node.try_get_context("github_repo"):
    GitHubDeploy(
        app, "GitHubDeploy", repo=app.node.try_get_context("github_repo"), sub_prefix=app.node.try_get_context("github_sub_prefix"),
        env=cdk.Environment(**env), tags={"project": name},
    )

app.synth()
