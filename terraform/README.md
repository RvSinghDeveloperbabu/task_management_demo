# Terraform for the Task App (two separate stacks)

Each folder is its own Terraform project. It has its own state, its own VPC, and you
`init`, `apply` and `destroy` it on its own.

| Folder | What it builds | Cost | Use it for |
|--------|----------------|------|------------|
| [ec2-k3s/](ec2-k3s/) | 1 EC2 server with **k3s** (light Kubernetes), ECR, SSM secrets, budget alert | Free tier, or about $0.01 to $0.02 per hour | **Daily practice.** Start here. |
| [eks/](eks/) | A real **EKS** cluster, 2 nodes, EBS driver, load balancer role | **About $0.20 per hour (about $5 per day)** | A few hours of EKS practice. Destroy the same day. |

Your Helm charts in `k8s/helm/` run on both. Only the values file changes:
`values-local.yaml` (laptop), `values-ec2.yaml` (k3s server), `values-aws.yaml` (EKS).

## What changed from the old single folder
| Old | Now |
|-----|-----|
| RDS Postgres (`aws_rds.tf`) | **Deleted.** Postgres runs in the cluster (Helm `postgres` chart). |
| NAT Gateway and Elastic IP | **Deleted.** About $33 a month saved. Servers sit in public subnets. |
| Private subnets | Deleted (they were only needed for NAT and RDS). |
| RDS security group | Deleted. |
| `eks.tf`, `lb-controller-iam.tf` | Moved into `eks/`, with fixes (see below). |
| One folder, one state | Two folders, two states. |

Fixes in `eks/`: the old file had no add-ons (nodes need `vpc-cni`), no EBS driver (Postgres
and Redis disks would stay `Pending`), a personal SSH key name, and an API open to the whole internet.

## Before you start (one time)

**1. Use an IAM user, never the root account**
- In the AWS console, create an IAM user, for example `terraform-practice`. Turn on MFA.
- Permissions for learning: the simplest is `AdministratorAccess` on this one practice user.
  It is still not root. Tighten it later. Never share its keys.
- Create an access key for the CLI, then:
  ```bash
  aws configure --profile task-app     # paste the key when it asks; it is saved in ~/.aws
  export AWS_PROFILE=task-app          # do this in every new terminal
  aws sts get-caller-identity          # shows which user you are
  ```
- Never put keys in `.tf` files, in `terraform.tfvars`, or in Git.

**2. Check what is free in your account**
Open **Billing > Free Tier** in the AWS console. The rules depend on when your account was created.

**3. Tools:** `terraform` (you have 1.17), `aws` CLI (you have it), and for the k3s stack the
Session Manager plugin: `brew install session-manager-plugin` (this changes your machine, so install it yourself).

## Rules that keep it cheap
- `terraform plan` first, and read it. Then `apply`.
- Finish every session with `terraform destroy` (EKS) or stop the server (EC2).
- Set the budget alert (`alert_email` in `ec2-k3s`). It covers the whole account.
- Check **Billing > Cost Explorer** the next day.
- Never commit `terraform.tfvars`, `*.tfstate` or kubeconfig files. `.gitignore` already blocks the first two.
  The state file contains the generated passwords.

## Leftovers in this folder (from the old setup)
`terraform.tfstate`, `terraform.tfstate.backup`, `terraform.tfvars`, `.terraform/` and
`.terraform.lock.hcl` belong to the old single project. The state is empty (nothing was deployed).
`terraform.tfvars` may still hold `db_password`. Once you are sure you do not need them, delete
them yourself. The new folders do not use them.
