resource "aws_ecs_cluster" "main" {
  name = local.name_prefix

  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name       = aws_ecs_cluster.main.name
  capacity_providers = ["FARGATE"]

  default_capacity_provider_strategy {
    capacity_provider = "FARGATE"
    weight            = 1
  }
}

resource "aws_service_discovery_private_dns_namespace" "internal" {
  count = var.enable_mock_vendor ? 1 : 0

  name        = "${local.name_prefix}.internal"
  description = "Private DNS namespace for internal-only services in ${local.name_prefix}."
  vpc         = var.vpc_id
}

resource "aws_service_discovery_service" "vendor" {
  count = var.enable_mock_vendor ? 1 : 0

  name = "vendor"

  dns_config {
    namespace_id = aws_service_discovery_private_dns_namespace.internal[0].id

    dns_records {
      ttl  = 10
      type = "A"
    }

    routing_policy = "MULTIVALUE"
  }

  health_check_custom_config {
    failure_threshold = 1
  }
}

resource "aws_ecs_task_definition" "app" {
  family                   = "${local.name_prefix}-app"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = tostring(var.app_cpu)
  memory                   = tostring(var.app_memory)
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  container_definitions = jsonencode([
    merge(
      {
        name                   = "app"
        image                  = var.image
        essential              = true
        readonlyRootFilesystem = true
        stopTimeout            = 15

        portMappings = [
          {
            containerPort = 3000
            hostPort      = 3000
            protocol      = "tcp"
          }
        ]

        environment = [
          { name = "NODE_ENV", value = "production" },
          { name = "BFF_PORT", value = "3000" },
          { name = "WEB_DIST_DIR", value = "/app/dist/web" },
          { name = "VENDOR_BASE_URL", value = local.effective_vendor_base_url },
          { name = "ALLOW_INSECURE_VENDOR_URL", value = var.enable_mock_vendor ? "true" : "false" },
          { name = "LOG_FORMAT", value = "emf" },
          { name = "LOG_LEVEL", value = "info" },
          { name = "SHUTDOWN_TIMEOUT_MS", value = "10000" },
        ]

        secrets = [
          {
            name      = "VENDOR_API_KEY"
            valueFrom = aws_secretsmanager_secret.vendor_api_key.arn
          }
        ]

        healthCheck = {
          command = [
            "CMD",
            "node",
            "-e",
            "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))",
          ]
          interval    = 30
          timeout     = 5
          retries     = 3
          startPeriod = 10
        }

        logConfiguration = {
          logDriver = "awslogs"
          options = {
            "awslogs-group"         = aws_cloudwatch_log_group.app.name
            "awslogs-region"        = var.aws_region
            "awslogs-stream-prefix" = "app"
          }
        }
      },
      local.app_repository_credentials != null ? { repositoryCredentials = local.app_repository_credentials } : {},
    )
  ])
}

resource "aws_ecs_service" "app" {
  name                               = "${local.name_prefix}-app"
  cluster                            = aws_ecs_cluster.main.id
  task_definition                    = aws_ecs_task_definition.app.arn
  desired_count                      = var.app_desired_count
  launch_type                        = "FARGATE"
  health_check_grace_period_seconds  = 30
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  enable_execute_command             = false

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = "app"
    container_port   = 3000
  }

  depends_on = [aws_lb_listener.https]
}

resource "aws_appautoscaling_target" "app" {
  service_namespace  = "ecs"
  scalable_dimension = "ecs:service:DesiredCount"
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.app.name}"
  min_capacity       = var.app_desired_count
  max_capacity       = var.app_max_count
}

resource "aws_appautoscaling_policy" "app_cpu" {
  name               = "${local.name_prefix}-app-cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.app.service_namespace
  scalable_dimension = aws_appautoscaling_target.app.scalable_dimension
  resource_id        = aws_appautoscaling_target.app.resource_id

  target_tracking_scaling_policy_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }

    target_value       = 65
    scale_in_cooldown  = 180
    scale_out_cooldown = 60
  }
}

resource "aws_ecs_task_definition" "vendor" {
  count = var.enable_mock_vendor ? 1 : 0

  family                   = "${local.name_prefix}-vendor"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "256"
  memory                   = "512"
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  container_definitions = jsonencode([
    merge(
      {
        name                   = "vendor"
        image                  = var.image
        command                = ["node", "dist/vendor/server.js"]
        essential              = true
        readonlyRootFilesystem = true
        stopTimeout            = 15

        portMappings = [
          {
            containerPort = 4000
            hostPort      = 4000
            protocol      = "tcp"
          }
        ]

        environment = [
          { name = "NODE_ENV", value = "production" },
          { name = "VENDOR_PORT", value = "4000" },
          { name = "FAILURE_RATE", value = "0.2" },
          { name = "SLOW_RATE", value = "0.05" },
        ]

        secrets = [
          {
            name      = "VENDOR_API_KEY"
            valueFrom = aws_secretsmanager_secret.vendor_api_key.arn
          }
        ]

        healthCheck = {
          command = [
            "CMD",
            "node",
            "-e",
            "fetch('http://127.0.0.1:4000/healthz', { headers: { 'api-key': process.env.VENDOR_API_KEY } }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))",
          ]
          interval    = 30
          timeout     = 5
          retries     = 3
          startPeriod = 10
        }

        logConfiguration = {
          logDriver = "awslogs"
          options = {
            "awslogs-group"         = aws_cloudwatch_log_group.vendor[0].name
            "awslogs-region"        = var.aws_region
            "awslogs-stream-prefix" = "vendor"
          }
        }
      },
      local.app_repository_credentials != null ? { repositoryCredentials = local.app_repository_credentials } : {},
    )
  ])
}

resource "aws_ecs_service" "vendor" {
  count = var.enable_mock_vendor ? 1 : 0

  name                               = "${local.name_prefix}-vendor"
  cluster                            = aws_ecs_cluster.main.id
  task_definition                    = aws_ecs_task_definition.vendor[0].arn
  desired_count                      = 1
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  enable_execute_command             = false

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.vendor[0].id]
    assign_public_ip = false
  }

  service_registries {
    registry_arn = aws_service_discovery_service.vendor[0].arn
  }
}
