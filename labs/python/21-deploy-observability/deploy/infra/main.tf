# The trip planner on AWS: a function URL, two Lambda functions, a DynamoDB table and an S3 bucket.
# Run ../build.sh first. This lab doesn't apply it for you: read the plan before you do.

terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.4"
    }
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { project = var.name }
  }
}

data "aws_caller_identity" "me" {}

locals {
  account = data.aws_caller_identity.me.account_id
}

# Trips: one item per request, with its status, cost and where the document is. Gone after 30 days.
resource "aws_dynamodb_table" "trips" {
  name         = "${var.name}-trips"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "trip_id"

  attribute {
    name = "trip_id"
    type = "S"
  }

  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = true
  }
}

# The plans and travel documents. Private: the API hands out links that work for an hour.
resource "aws_s3_bucket" "trips" {
  bucket_prefix = "${var.name}-trips-"
}

resource "aws_s3_bucket_public_access_block" "trips" {
  bucket                  = aws_s3_bucket.trips.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "trips" {
  bucket = aws_s3_bucket.trips.id
  rule {
    id     = "forget-old-trips"
    status = "Enabled"
    filter {
      prefix = "trips/"
    }
    expiration {
      days = 30
    }
  }
}

# One package for both functions. build.sh fills the folder.
data "archive_file" "package" {
  type        = "zip"
  source_dir  = "${path.module}/../build"
  output_path = "${path.module}/package.zip"
}

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

# The worker plans the trip: it calls Bedrock, and writes to the table and the bucket.
resource "aws_iam_role" "worker" {
  name               = "${var.name}-worker"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "worker_logs" {
  role       = aws_iam_role.worker.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy_attachment" "worker_xray" {
  role       = aws_iam_role.worker.name
  policy_arn = "arn:aws:iam::aws:policy/AWSXRayDaemonWriteAccess"
}

data "aws_iam_policy_document" "worker" {
  statement {
    sid     = "AskTheModel"
    actions = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
    # A global inference profile can send the call to any region, so the model is allowed everywhere.
    resources = [
      "arn:aws:bedrock:*:${local.account}:inference-profile/global.anthropic.claude-*",
      "arn:aws:bedrock:*::foundation-model/anthropic.claude-*",
      "arn:aws:bedrock:::foundation-model/anthropic.claude-*",
    ]
  }
  statement {
    sid       = "TheTrip"
    actions   = ["dynamodb:GetItem", "dynamodb:UpdateItem"]
    resources = [aws_dynamodb_table.trips.arn]
  }
  statement {
    sid       = "TheDocument"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.trips.arn}/trips/*"]
  }
}

resource "aws_iam_role_policy" "worker" {
  role   = aws_iam_role.worker.id
  policy = data.aws_iam_policy_document.worker.json
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/aws/lambda/${var.name}-worker"
  retention_in_days = 14
}

resource "aws_lambda_function" "worker" {
  function_name    = "${var.name}-worker"
  role             = aws_iam_role.worker.arn
  runtime          = "python3.13"
  architectures    = ["arm64"]
  handler          = "worker.handler"
  filename         = data.archive_file.package.output_path
  source_code_hash = data.archive_file.package.output_base64sha256
  memory_size      = 1024
  # A trip took 60 to 80 seconds in the lab runs. Room for a slow day, and well under Lambda's 15 minutes.
  timeout = 300

  environment {
    variables = {
      TRIPS_TABLE  = aws_dynamodb_table.trips.name
      TRIPS_BUCKET = aws_s3_bucket.trips.id
      # Optional: an OpenTelemetry collector for the spans, like the ADOT collector or Langfuse.
      OTEL_EXPORTER_OTLP_ENDPOINT = var.otlp_endpoint
    }
  }

  tracing_config {
    mode = "Active"
  }

  depends_on = [aws_cloudwatch_log_group.worker]
}

# Lambda tries a failed async call twice more by default. Each try costs money, and the user can just ask again.
resource "aws_lambda_function_event_invoke_config" "worker" {
  function_name          = aws_lambda_function.worker.function_name
  maximum_retry_attempts = 0
}

# The API takes the request, writes it down, starts the worker and hands out links.
resource "aws_iam_role" "api" {
  name               = "${var.name}-api"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "api_logs" {
  role       = aws_iam_role.api.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy_attachment" "api_xray" {
  role       = aws_iam_role.api.name
  policy_arn = "arn:aws:iam::aws:policy/AWSXRayDaemonWriteAccess"
}

data "aws_iam_policy_document" "api" {
  statement {
    sid       = "TheTrip"
    actions   = ["dynamodb:PutItem", "dynamodb:GetItem"]
    resources = [aws_dynamodb_table.trips.arn]
  }
  statement {
    sid       = "StartTheWorker"
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.worker.arn]
  }
  statement {
    # A presigned link only works if the role that signs it can read the object.
    sid       = "SignTheLink"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.trips.arn}/trips/*"]
  }
}

resource "aws_iam_role_policy" "api" {
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${var.name}-api"
  retention_in_days = 14
}

resource "aws_lambda_function" "api" {
  function_name    = "${var.name}-api"
  role             = aws_iam_role.api.arn
  runtime          = "python3.13"
  architectures    = ["arm64"]
  handler          = "api.handler"
  filename         = data.archive_file.package.output_path
  source_code_hash = data.archive_file.package.output_base64sha256
  memory_size      = 256
  timeout          = 10

  environment {
    variables = {
      TRIPS_TABLE     = aws_dynamodb_table.trips.name
      TRIPS_BUCKET    = aws_s3_bucket.trips.id
      WORKER_FUNCTION = aws_lambda_function.worker.function_name
    }
  }

  tracing_config {
    mode = "Active"
  }

  depends_on = [aws_cloudwatch_log_group.api]
}

# AWS_IAM: only callers with AWS credentials that are allowed to invoke the URL get in.
resource "aws_lambda_function_url" "api" {
  function_name      = aws_lambda_function.api.function_name
  authorization_type = "AWS_IAM"
}
