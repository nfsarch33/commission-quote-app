output "alb_dns_name" {
  description = "Public DNS name of the Application Load Balancer."
  value       = aws_lb.app.dns_name
}

output "dashboard_name" {
  description = "Name of the CloudWatch operational dashboard."
  value       = aws_cloudwatch_dashboard.app.dashboard_name
}

output "ecs_cluster_name" {
  description = "Name of the ECS Fargate cluster."
  value       = aws_ecs_cluster.main.name
}

output "ecs_service_name" {
  description = "Name of the BFF/UI ECS service."
  value       = aws_ecs_service.app.name
}

output "log_group_name" {
  description = "CloudWatch Logs group receiving structured JSON and EMF logs from the BFF."
  value       = aws_cloudwatch_log_group.app.name
}

output "vendor_api_key_secret_arn" {
  description = "ARN of the Secrets Manager secret where the vendor API key value must be stored out-of-band."
  value       = aws_secretsmanager_secret.vendor_api_key.arn
}
