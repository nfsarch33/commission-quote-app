# AWS Infrastructure (`infra/`)

Terraform stack for running the Commission Quote App on **AWS ECS Fargate** behind an **Application Load Balancer**, with **Secrets Manager** key injection, **KMS** encryption, and **CloudWatch Embedded Metric Format (EMF)** alarms and dashboard.

> **Scope note:** This configuration is validated offline (`terraform fmt`, `terraform validate`, `trivy config`) in CI and is **not** deployed automatically unless `AWS_DEPLOY_ENABLED=true` is enabled in repository variables with a protected `production` environment.

## Assumptions and version floor

- **Runtime:** Terraform `>= 1.10, < 2.0` (tested on `1.13.2`), AWS provider `~> 5.80`.
- **Remote state:** S3 backend with `encrypt = true` and native S3 locking (`use_lockfile = true`). Bucket, key, and region are passed via `-backend-config` at `terraform init`.
- **Networking boundary:** The stack takes an existing `vpc_id`, two `public_subnet_ids` (ALB), and two `private_subnet_ids` (Fargate tasks). Private subnets are assumed to have outbound HTTPS via a NAT Gateway or VPC Interface Endpoints (ECR/GHCR, Secrets Manager, CloudWatch Logs). VPC provisioning belongs in a separate networking layer with a different blast radius.
- **TLS:** Port 80 permanently redirects (`301`) to port 443 using `ELBSecurityPolicy-TLS13-1-2-2021-06` and an ACM certificate ARN.

## Security controls

- **No secrets in Terraform state:** Terraform creates the Secrets Manager container (`aws_secretsmanager_secret.vendor_api_key`) only. Populate the value out-of-band before the first task starts:

  ```bash
  aws secretsmanager put-secret-value \
    --secret-id commission-quote-app-prod/vendor-api-key \
    --secret-string '<vendor-api-key>'
  ```

- **Least privilege IAM:** Execution role can read only the declared secret ARN(s) and decrypt only with the stack's CMK. Task role starts with zero permissions.
- **Hardened containers:** Non-root image (`USER node`), `readonlyRootFilesystem = true`, `enable_execute_command = false`, deployment circuit breaker with automatic rollback, `stopTimeout = 15` aligned with `SHUTDOWN_TIMEOUT_MS = 10000`.
- **Private mock vendor option:** Setting `enable_mock_vendor = true` (for staging/demo) deploys the mock vendor into private subnets behind Cloud Map DNS, accepting port `4000` only from the BFF security group.

## Local validation (no AWS credentials needed)

```bash
terraform -chdir=infra fmt -check -diff
terraform -chdir=infra init -backend=false
terraform -chdir=infra validate
trivy config infra --severity HIGH,CRITICAL --exit-code 1
```

## Mapping to EKS estates

For teams standardising on Amazon EKS instead of ECS Fargate, the exact same container image and runtime contract map 1:1:

| This stack (ECS Fargate) | EKS equivalent |
|---|---|
| `aws_ecs_task_definition` + `aws_ecs_service` | `Deployment` + `HorizontalPodAutoscaler` + `PodDisruptionBudget` |
| `aws_lb` + `aws_lb_target_group` (`/healthz`) | AWS Load Balancer Controller `Ingress` + liveness `/healthz` + readiness `/readyz` |
| `aws_secretsmanager_secret` via `secrets[].valueFrom` | External Secrets Operator (`ExternalSecret` → Kubernetes `Secret`) + IRSA / Pod Identity |
| `awslogs` + CloudWatch EMF | Fluent Bit / ADOT Collector → CloudWatch Logs & Prometheus/OTLP |

## Rollback

ECS deployments enable `deployment_circuit_breaker` with `rollback = true`, automatically reverting to the previous task definition if new tasks fail `/healthz` checks. Infrastructure changes are rolled back by reverting the git commit and applying the reviewed Terraform plan.
