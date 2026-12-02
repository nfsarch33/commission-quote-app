locals {
  name_prefix      = "${var.project_name}-${var.environment}"
  metric_namespace = "CommissionQuoteApp"
  alarm_actions    = var.alarm_email != "" ? [aws_sns_topic.alarms[0].arn] : []

  effective_vendor_base_url = var.enable_mock_vendor ? "http://vendor.${local.name_prefix}.internal:4000" : var.vendor_base_url

  execution_secret_arns = compact([
    aws_secretsmanager_secret.vendor_api_key.arn,
    var.image_credentials_secret_arn,
  ])

  app_repository_credentials = var.image_credentials_secret_arn != "" ? {
    credentialsParameter = var.image_credentials_secret_arn
  } : null
}
