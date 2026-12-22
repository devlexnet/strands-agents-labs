output "api_url" {
  description = "POST /trips to plan one, GET /trips/<trip_id> to see how it went. Requests must be signed with SigV4."
  value       = aws_lambda_function_url.api.function_url
}

output "trips_table" {
  value = aws_dynamodb_table.trips.name
}

output "trips_bucket" {
  value = aws_s3_bucket.trips.id
}
