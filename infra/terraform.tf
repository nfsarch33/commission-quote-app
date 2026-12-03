terraform {
  required_version = ">= 1.10, < 2.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.80"
    }
  }

  # Bucket, key and region are supplied at `terraform init` via `-backend-config`
  # so the same stack deploys cleanly across dev, staging and production accounts.
  backend "s3" {
    encrypt      = true
    use_lockfile = true
  }
}
