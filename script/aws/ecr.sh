#!/bin/bash
# Refreshes the ECR pull secret for local Kubernetes.
# Uses your system AWS credentials from ~/.aws/
# Usage: ecr.sh once | watch
set -euo pipefail

export AWS_PROFILE="terraform-user" ## change according to IAM user

## APP Settings
REGION="ap-southeast-2"
NAMESPACE="task-app-namespace"
CONTEXT="docker-desktop"
SECRET="ecr-secret"
REFRESH_SECONDS=1800

k() { kubectl --context "$CONTEXT" "$@"; }

# Refresh the secret
once() {
  account_id=$(aws sts get-caller-identity --query Account --output text)
  password=$(aws ecr get-login-password --region "$REGION")

  k get namespace "$NAMESPACE" >/dev/null 2>&1 || k create namespace "$NAMESPACE"

  k create secret docker-registry "$SECRET" \
    --namespace "$NAMESPACE" \
    --docker-server="${account_id}.dkr.ecr.${REGION}.amazonaws.com" \
    --docker-username=AWS \
    --docker-password="$password" \
    --dry-run=client -o yaml | k apply -f -

  k patch serviceaccount default --namespace "$NAMESPACE" \
    -p "{\"imagePullSecrets\":[{\"name\":\"$SECRET\"}]}"

  echo "$(date): $SECRET refreshed"
}


# Repeat automatically
watch_loop() {
  echo "Refreshing every $((REFRESH_SECONDS / 60)) minutes. Press Ctrl+C to stop."
  last=0
  while true; do
    now=$(date +%s)
    if [ $((now - last)) -ge "$REFRESH_SECONDS" ]; then
      if bash "$0" once; then
        last=$now
      else
        echo "$(date): refresh failed, retrying in 1 minute" >&2
      fi
    fi
    sleep 60
  done
}

# Choose the command
case "${1:-once}" in
  once)  once ;;
  watch) watch_loop ;;
  *)     echo "Usage: $0 setup | once | watch" >&2; exit 1 ;;
esac