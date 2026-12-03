variable "alarm_email" {
  description = "Optional email address subscribed to CloudWatch alarm notifications via SNS. Leave empty to create alarms without an email subscription."
  type        = string
  default     = ""
  nullable    = false
}

variable "allowed_ingress_cidrs" {
  description = "CIDR blocks allowed to reach the Application Load Balancer over HTTPS (and HTTP redirect). Supply explicit office/WAF CIDRs or [\"0.0.0.0/0\"] for public web access."
  type        = list(string)
  nullable    = false

  validation {
    condition     = length(var.allowed_ingress_cidrs) > 0
    error_message = "At least one ingress CIDR block must be provided."
  }
}

variable "app_cpu" {
  description = "Fargate CPU units for the BFF/UI task (256 = 0.25 vCPU)."
  type        = number
  default     = 256
  nullable    = false

  validation {
    condition     = contains([256, 512, 1024, 2048, 4096], var.app_cpu)
    error_message = "app_cpu must be a valid Fargate CPU allocation (256, 512, 1024, 2048, or 4096)."
  }
}

variable "app_desired_count" {
  description = "Desired number of running BFF/UI Fargate tasks (minimum 2 for multi-AZ availability in production)."
  type        = number
  default     = 2
  nullable    = false

  validation {
    condition     = var.app_desired_count >= 1
    error_message = "app_desired_count must be at least 1."
  }
}

variable "app_max_count" {
  description = "Maximum number of BFF/UI Fargate tasks for CPU target-tracking autoscaling."
  type        = number
  default     = 4
  nullable    = false

  validation {
    condition     = var.app_max_count >= var.app_desired_count
    error_message = "app_max_count must be greater than or equal to app_desired_count."
  }
}

variable "app_memory" {
  description = "Fargate memory in MiB for the BFF/UI task."
  type        = number
  default     = 512
  nullable    = false

  validation {
    condition     = var.app_memory >= 512
    error_message = "app_memory must be at least 512 MiB."
  }
}

variable "aws_region" {
  description = "AWS Region where the stack is deployed."
  type        = string
  default     = "ap-southeast-2"
  nullable    = false
}

variable "certificate_arn" {
  description = "ACM certificate ARN attached to the HTTPS 443 listener on the Application Load Balancer."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^arn:aws:acm:[a-z0-9-]+:[0-9]{12}:certificate/[a-zA-Z0-9-]+$", var.certificate_arn))
    error_message = "certificate_arn must be a valid ACM certificate ARN."
  }
}

variable "enable_mock_vendor" {
  description = "Deploy the internal-only mock vendor ECS service for staging or demo environments. Keep false in production."
  type        = bool
  default     = false
  nullable    = false
}

variable "environment" {
  description = "Deployment environment name."
  type        = string
  default     = "prod"
  nullable    = false

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be one of dev, staging, or prod."
  }
}

variable "image" {
  description = "Immutable container image URI (pinned by SHA tag or digest, never :latest)."
  type        = string
  nullable    = false

  validation {
    condition     = !endswith(var.image, ":latest") && length(trimspace(var.image)) > 0
    error_message = "image must be a non-empty immutable image reference and must not use the :latest tag."
  }
}

variable "image_credentials_secret_arn" {
  description = "Optional Secrets Manager ARN holding private registry credentials (e.g. GHCR) for ECS image pulls."
  type        = string
  default     = ""
  nullable    = false
}

variable "log_retention_days" {
  description = "CloudWatch Logs retention period in days."
  type        = number
  default     = 30
  nullable    = false

  validation {
    condition     = contains([7, 14, 30, 60, 90, 180, 365], var.log_retention_days)
    error_message = "log_retention_days must be one of 7, 14, 30, 60, 90, 180, or 365."
  }
}

variable "private_subnet_ids" {
  description = "Private subnet IDs across at least two Availability Zones for ECS Fargate tasks (must have NAT or VPC endpoints)."
  type        = list(string)
  nullable    = false

  validation {
    condition     = length(var.private_subnet_ids) >= 2
    error_message = "At least two private subnet IDs across separate Availability Zones are required."
  }
}

variable "project_name" {
  description = "Short lowercase project slug used as a prefix for AWS resources."
  type        = string
  default     = "commission-quote-app"
  nullable    = false

  validation {
    condition     = can(regex("^[a-z0-9-]+$", var.project_name))
    error_message = "project_name must contain only lowercase letters, digits, and hyphens."
  }
}

variable "public_subnet_ids" {
  description = "Public subnet IDs across at least two Availability Zones for the Application Load Balancer."
  type        = list(string)
  nullable    = false

  validation {
    condition     = length(var.public_subnet_ids) >= 2
    error_message = "At least two public subnet IDs across separate Availability Zones are required."
  }
}

variable "vendor_base_url" {
  description = "HTTPS base URL of the external commission vendor API (ignored when enable_mock_vendor is true)."
  type        = string
  default     = ""
  nullable    = false

  validation {
    condition     = var.enable_mock_vendor || startswith(var.vendor_base_url, "https://")
    error_message = "vendor_base_url must start with https:// when enable_mock_vendor is false."
  }
}

variable "vpc_id" {
  description = "Existing VPC ID where the ALB and ECS services run."
  type        = string
  nullable    = false

  validation {
    condition     = startswith(var.vpc_id, "vpc-")
    error_message = "vpc_id must be a valid AWS VPC identifier starting with vpc-."
  }
}
