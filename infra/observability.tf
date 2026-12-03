resource "aws_cloudwatch_log_group" "app" {
  name              = "/ecs/${local.name_prefix}/app"
  retention_in_days = var.log_retention_days
  kms_key_id        = aws_kms_key.platform.arn
}

resource "aws_cloudwatch_log_group" "vendor" {
  count = var.enable_mock_vendor ? 1 : 0

  name              = "/ecs/${local.name_prefix}/vendor"
  retention_in_days = var.log_retention_days
  kms_key_id        = aws_kms_key.platform.arn
}

resource "aws_sns_topic" "alarms" {
  count = var.alarm_email != "" ? 1 : 0

  name              = "${local.name_prefix}-alarms"
  kms_master_key_id = aws_kms_key.platform.id
}

resource "aws_sns_topic_subscription" "alarms_email" {
  count = var.alarm_email != "" ? 1 : 0

  topic_arn = aws_sns_topic.alarms[0].arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

# M-of-N alarms: 2 breaching 1-minute periods out of 3, explicit missing-data handling,
# and p95 tail latency instead of averages.
resource "aws_cloudwatch_metric_alarm" "vendor_failure_rate" {
  alarm_name          = "${local.name_prefix}-vendor-failure-rate"
  alarm_description   = "Vendor quote failure rate exceeded 5% over 2 of 3 one-minute periods (EMF metrics)."
  comparison_operator = "GreaterThanThreshold"
  threshold           = 5
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions

  metric_query {
    id          = "failure_rate"
    expression  = "IF(requests > 0, (failures / requests) * 100, 0)"
    label       = "Vendor Failure Rate (%)"
    return_data = true
  }

  metric_query {
    id = "failures"
    metric {
      metric_name = "VendorFailures"
      namespace   = local.metric_namespace
      period      = 60
      stat        = "Sum"
      dimensions = {
        Service = "bff"
      }
    }
  }

  metric_query {
    id = "requests"
    metric {
      metric_name = "RequestCount"
      namespace   = local.metric_namespace
      period      = 60
      stat        = "Sum"
      dimensions = {
        Service = "bff"
      }
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "request_latency_p95" {
  alarm_name          = "${local.name_prefix}-request-latency-p95"
  alarm_description   = "BFF p95 request latency exceeded 2500 ms over 2 of 3 one-minute periods."
  namespace           = local.metric_namespace
  metric_name         = "RequestLatency"
  extended_statistic  = "p95"
  period              = 60
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  comparison_operator = "GreaterThanThreshold"
  threshold           = 2500
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions

  dimensions = {
    Service = "bff"
  }
}

resource "aws_cloudwatch_metric_alarm" "alb_5xx" {
  alarm_name          = "${local.name_prefix}-alb-target-5xx"
  alarm_description   = "ALB target 5xx responses exceeded 5 in 2 of 3 one-minute periods."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HTTPCode_Target_5XX_Count"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  comparison_operator = "GreaterThanThreshold"
  threshold           = 5
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions

  dimensions = {
    LoadBalancer = aws_lb.app.arn_suffix
    TargetGroup  = aws_lb_target_group.app.arn_suffix
  }
}

resource "aws_cloudwatch_metric_alarm" "unhealthy_hosts" {
  alarm_name          = "${local.name_prefix}-unhealthy-hosts"
  alarm_description   = "One or more BFF tasks failed ALB /healthz checks."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "UnHealthyHostCount"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions

  dimensions = {
    LoadBalancer = aws_lb.app.arn_suffix
    TargetGroup  = aws_lb_target_group.app.arn_suffix
  }
}

resource "aws_cloudwatch_dashboard" "app" {
  dashboard_name = local.name_prefix

  dashboard_body = jsonencode({
    widgets = [
      {
        type   = "metric"
        x      = 0
        y      = 0
        width  = 12
        height = 6
        properties = {
          title  = "Quote Requests & Vendor Failures (EMF)"
          region = var.aws_region
          stat   = "Sum"
          period = 60
          metrics = [
            [local.metric_namespace, "RequestCount", "Service", "bff"],
            [local.metric_namespace, "VendorAttempts", "Service", "bff"],
            [local.metric_namespace, "VendorFailures", "Service", "bff"],
          ]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 0
        width  = 12
        height = 6
        properties = {
          title  = "BFF Latency p50 / p95 / p99 (ms)"
          region = var.aws_region
          period = 60
          metrics = [
            [local.metric_namespace, "RequestLatency", "Service", "bff", { stat = "p50", label = "p50" }],
            ["...", { stat = "p95", label = "p95" }],
            ["...", { stat = "p99", label = "p99" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 6
        width  = 12
        height = 6
        properties = {
          title  = "ALB Status Codes & Healthy Hosts"
          region = var.aws_region
          period = 60
          metrics = [
            ["AWS/ApplicationELB", "HTTPCode_Target_2XX_Count", "TargetGroup", aws_lb_target_group.app.arn_suffix, "LoadBalancer", aws_lb.app.arn_suffix, { stat = "Sum" }],
            [".", "HTTPCode_Target_4XX_Count", ".", ".", ".", ".", { stat = "Sum" }],
            [".", "HTTPCode_Target_5XX_Count", ".", ".", ".", ".", { stat = "Sum" }],
            [".", "HealthyHostCount", ".", ".", ".", ".", { stat = "Minimum" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 6
        width  = 12
        height = 6
        properties = {
          title  = "ECS Service CPU & Memory (%)"
          region = var.aws_region
          period = 60
          stat   = "Average"
          metrics = [
            ["AWS/ECS", "CPUUtilization", "ClusterName", aws_ecs_cluster.main.name, "ServiceName", aws_ecs_service.app.name],
            [".", "MemoryUtilization", ".", ".", ".", "."],
          ]
        }
      }
    ]
  })
}
