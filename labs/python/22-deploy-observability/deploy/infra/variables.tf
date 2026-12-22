variable "region" {
  description = "Where the functions, table and bucket go. Bedrock's global inference profile works from here."
  type        = string
  default     = "eu-north-1"
}

variable "name" {
  description = "Prefix for every resource name."
  type        = string
  default     = "trip-planner"
}

variable "otlp_endpoint" {
  description = "An OpenTelemetry collector for the agent's spans. Empty means the spans only feed the cost in DynamoDB."
  type        = string
  default     = ""
}
