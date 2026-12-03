# Example values for local plan/review. Replace placeholders before applying in a real AWS account.
aws_region            = "ap-southeast-2"
environment           = "staging"
project_name          = "commission-quote-app"
vpc_id                = "vpc-0123456789abcdef0"
allowed_ingress_cidrs = ["203.0.113.0/24"] # Replace with office/WAF CIDRs or ["0.0.0.0/0"] for public internet
public_subnet_ids = [
  "subnet-01111111111111111",
  "subnet-02222222222222222",
]
private_subnet_ids = [
  "subnet-03333333333333333",
  "subnet-04444444444444444",
]
certificate_arn    = "arn:aws:acm:ap-southeast-2:123456789012:certificate/00000000-0000-0000-0000-000000000000"
image              = "ghcr.io/example-org/commission-quote-app:sha-0000000"
vendor_base_url    = "https://vendor.example.com"
enable_mock_vendor = false
app_desired_count  = 2
app_max_count      = 4
log_retention_days = 30
alarm_email        = ""
