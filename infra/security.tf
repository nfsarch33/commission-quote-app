data "aws_caller_identity" "current" {}

data "aws_iam_policy_document" "kms_platform" {
  statement {
    sid    = "AllowAccountAdministration"
    effect = "Allow"

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }

    actions   = ["kms:*"]
    resources = ["*"]
  }

  statement {
    sid    = "AllowCloudWatchLogsEncryption"
    effect = "Allow"

    principals {
      type        = "Service"
      identifiers = ["logs.${var.aws_region}.amazonaws.com"]
    }

    actions = [
      "kms:Encrypt",
      "kms:Decrypt",
      "kms:ReEncrypt*",
      "kms:GenerateDataKey*",
      "kms:DescribeKey",
    ]
    resources = ["*"]

    condition {
      test     = "ArnLike"
      variable = "kms:EncryptionContext:aws:logs:arn"
      values   = ["arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:/ecs/${local.name_prefix}/*"]
    }
  }

  statement {
    sid    = "AllowCloudWatchAlarmsPublishToSNS"
    effect = "Allow"

    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }

    actions = [
      "kms:Decrypt",
      "kms:GenerateDataKey*",
    ]
    resources = ["*"]
  }
}

resource "aws_kms_key" "platform" {
  description             = "Customer-managed key encrypting Secrets Manager secrets, CloudWatch Logs, and SNS topics for ${local.name_prefix}."
  deletion_window_in_days = 14
  enable_key_rotation     = true
  policy                  = data.aws_iam_policy_document.kms_platform.json
}

resource "aws_kms_alias" "platform" {
  name          = "alias/${local.name_prefix}"
  target_key_id = aws_kms_key.platform.key_id
}

# Secret container only: the API key value is written out-of-band (AWS CLI / Console / external secrets)
# so secret material never appears in Terraform variables, plans, or state.
resource "aws_secretsmanager_secret" "vendor_api_key" {
  name                    = "${local.name_prefix}/vendor-api-key"
  description             = "API key sent by the BFF to the upstream commission vendor."
  kms_key_id              = aws_kms_key.platform.arn
  recovery_window_in_days = var.environment == "prod" ? 30 : 0
}

data "aws_iam_policy_document" "ecs_assume_role" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "ecs_execution" {
  name               = "${local.name_prefix}-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume_role.json
}

resource "aws_iam_role_policy_attachment" "ecs_execution_managed" {
  role       = aws_iam_role.ecs_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "ecs_execution_secrets" {
  statement {
    sid       = "ReadConfiguredSecrets"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = local.execution_secret_arns
  }

  statement {
    sid       = "DecryptPlatformKey"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [aws_kms_key.platform.arn]
  }
}

resource "aws_iam_role_policy" "ecs_execution_secrets" {
  name   = "${local.name_prefix}-ecs-execution-secrets"
  role   = aws_iam_role.ecs_execution.id
  policy = data.aws_iam_policy_document.ecs_execution_secrets.json
}

# Dedicated runtime task role with zero default permissions (least privilege).
resource "aws_iam_role" "ecs_task" {
  name               = "${local.name_prefix}-ecs-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume_role.json
}

# Security groups use standalone rule resources (never inline ingress/egress blocks).
resource "aws_security_group" "alb" {
  name        = "${local.name_prefix}-alb"
  description = "Ingress to the public Application Load Balancer and egress only to the BFF service."
  vpc_id      = var.vpc_id

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  for_each = toset(var.allowed_ingress_cidrs)

  security_group_id = aws_security_group.alb.id
  description       = "Allow HTTPS from ${each.value}"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_ingress_rule" "alb_http_redirect" {
  for_each = toset(var.allowed_ingress_cidrs)

  security_group_id = aws_security_group.alb.id
  description       = "Allow HTTP for permanent redirect to HTTPS from ${each.value}"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_egress_rule" "alb_to_app" {
  security_group_id            = aws_security_group.alb.id
  description                  = "Forward traffic from ALB to BFF tasks on port 3000"
  ip_protocol                  = "tcp"
  from_port                    = 3000
  to_port                      = 3000
  referenced_security_group_id = aws_security_group.app.id
}

resource "aws_security_group" "app" {
  name        = "${local.name_prefix}-app"
  description = "Ingress only from the ALB; outbound HTTPS to vendor API and AWS endpoints."
  vpc_id      = var.vpc_id

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_security_group_ingress_rule" "app_from_alb" {
  security_group_id            = aws_security_group.app.id
  description                  = "Allow BFF traffic from the ALB security group"
  ip_protocol                  = "tcp"
  from_port                    = 3000
  to_port                      = 3000
  referenced_security_group_id = aws_security_group.alb.id
}

resource "aws_vpc_security_group_egress_rule" "app_https_outbound" {
  security_group_id = aws_security_group.app.id
  description       = "Allow outbound HTTPS to the vendor API, image registry, Secrets Manager, and CloudWatch"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  # trivy:ignore:AVD-AWS-0104 Outbound TCP/443 only for external vendor API and AWS endpoints; narrow to VPC Interface Endpoints when available.
  cidr_ipv4 = "0.0.0.0/0"
}

resource "aws_security_group" "vendor" {
  count = var.enable_mock_vendor ? 1 : 0

  name        = "${local.name_prefix}-vendor"
  description = "Internal-only mock vendor reachable solely from the BFF security group."
  vpc_id      = var.vpc_id

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_security_group_egress_rule" "app_to_vendor" {
  count = var.enable_mock_vendor ? 1 : 0

  security_group_id            = aws_security_group.app.id
  description                  = "Allow BFF to call internal mock vendor on port 4000"
  ip_protocol                  = "tcp"
  from_port                    = 4000
  to_port                      = 4000
  referenced_security_group_id = aws_security_group.vendor[0].id
}

resource "aws_vpc_security_group_ingress_rule" "vendor_from_app" {
  count = var.enable_mock_vendor ? 1 : 0

  security_group_id            = aws_security_group.vendor[0].id
  description                  = "Allow mock vendor requests only from the BFF security group"
  ip_protocol                  = "tcp"
  from_port                    = 4000
  to_port                      = 4000
  referenced_security_group_id = aws_security_group.app.id
}

resource "aws_vpc_security_group_egress_rule" "vendor_https_outbound" {
  count = var.enable_mock_vendor ? 1 : 0

  security_group_id = aws_security_group.vendor[0].id
  description       = "Allow outbound HTTPS for image pulls, Secrets Manager, and CloudWatch Logs"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  # trivy:ignore:AVD-AWS-0104 Outbound TCP/443 only for image pulls and AWS endpoints; narrow to VPC Interface Endpoints when available.
  cidr_ipv4 = "0.0.0.0/0"
}
