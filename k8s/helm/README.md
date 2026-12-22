# Run the Task App with Helm (local and AWS)

## 1. What is in this folder

| Folder | What it installs | Release name |
|--------|------------------|--------------|
| `postgres/` | Postgres StatefulSet + headless Service | `postgres` |
| `redis/` | Redis StatefulSet + Service | `redis` |
| `task_app/` | API, Sidekiq, frontend, config, migration Job, Ingress, HPA, KEDA | `task-app` |
| `secrets/` | Your Secret files. Ignored by Git. Never commit them. |
| `kibana/` | Logging UI (not needed to run the app) |

**Install order:** Secret, then Postgres, then Redis, then task-app.
Postgres must be running first, because the migration Job runs **before** the app resources are created.

**All commands below run from this folder** (`k8s/helm`), unless a step says otherwise.

---

## 2. Spelling mistakes (already fixed on 2026-12-22)

`helm lint` passes even with wrong Kubernetes field names. These mistakes were found on 2026-12-21 and are now fixed. Keep the list as a reminder of what to look for:

| File in `task_app/templates/` | Wrong | Correct |
|------|-------|---------|
| `migration-job.yaml` | `apiVesrion` | `apiVersion` |
| `migration-job.yaml` | `namespece` | `namespace` |
| `migration-job.yaml` | `endFrom` | `envFrom` |
| `migration-job.yaml` | `wait-for-Postgres` | `wait-for-postgres` (no capital letters) |
| `api-deployment.yaml` | `runNonRoot` | `runAsNonRoot` |
| `api-deployment.yaml` | `task-app-cofigmap` | `task-app-configmap` |
| `api-hpa.yaml` | `avarageUtilization` | `averageUtilization` |
| `api-hpa.yaml` | `periondSeconds` | `periodSeconds` |
| `sidekiq-deployment.yaml` | `teeminationGracePeriodSeconds` | `terminationGracePeriodSeconds` |
| `sidekiq-keda.yaml` | `minRelicaCount` | `minReplicaCount` |
| `sidekiq-keda.yaml` | `maxRelicaCount` | `maxReplicaCount` |

Check again after any change (section 3, step 5).

---

## 3. Run on your local machine (Docker Desktop)

Cost: free.

### Step 1: Start the cluster
In Docker Desktop: **Settings > Kubernetes > Enable Kubernetes**. Wait until it is green.

```bash
kubectl config use-context docker-desktop   # always be sure you are on the local cluster
kubectl get nodes                           # should show "Ready"
```

### Step 2: Build the images
Use the tag `local`, not `latest`. With `latest`, Kubernetes always tries to download the image and fails.

```bash
docker build -t task-app-backend:local  ../../backend
docker build -t task-app-frontend:local ../../frontend
```

If pods later show `ErrImagePull`, your Docker Desktop cluster cannot see local images. In the Kubernetes settings, choose the **kubeadm** cluster type.

### Step 3: Install the Ingress controller (one time)
```bash
helm upgrade --install ingress-nginx ingress-nginx \
  --repo https://kubernetes.github.io/ingress-nginx \
  -n ingress-nginx --create-namespace
```

### Step 4: Create the namespace and the Secret
Create the file `secrets/secret-local.yaml`. Git ignores it because the name has "secret" in it.

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: task-app-secret          # the charts expect exactly this name
type: Opaque
stringData:
  POSTGRES_USER: taskapp
  POSTGRES_PASSWORD: change-me   # use letters and numbers only (it goes inside a URL)
  POSTGRES_DB: taskapp_production
  DATABASE_URL: "postgresql://taskapp:change-me@postgres-service:5432/taskapp_production?sslmode=disable"
  SECRET_KEY_BASE: "paste-output-of: openssl rand -hex 64"
```

```bash
kubectl create namespace task-app-namespace
kubectl apply -n task-app-namespace -f secrets/secret-local.yaml
```

### Step 5: Check the charts
```bash
helm lint ./task_app -f task_app/values-local.yaml

# Ask the cluster to check the YAML without creating anything. This catches spelling mistakes.
helm template task-app ./task_app -n task-app-namespace -f task_app/values-local.yaml \
  --set image.registry="" --set image.backend.tag=local --set image.frontend.tag=local \
  | kubectl apply --dry-run=server -f -
```

### Step 6: Install
```bash
helm upgrade --install postgres ./postgres -n task-app-namespace
helm upgrade --install redis    ./redis    -n task-app-namespace
kubectl get pods -n task-app-namespace       # wait until postgres-0 and redis-0 are Ready

helm upgrade --install task-app ./task_app -n task-app-namespace \
  -f task_app/values-local.yaml \
  --set image.registry="" --set image.pullSecret="" \
  --set image.backend.tag=local --set image.frontend.tag=local
```
`values-local.yaml` points to ECR. The `--set` flags change it to your local images.

### Step 7: Test
```bash
kubectl get pods,svc,ingress -n task-app-namespace
kubectl logs job/rails-migration-job -n task-app-namespace
```
Open http://task.localhost. Add a task. It should go `pending`, `processing`, `done`.

If the page does not open:
```bash
kubectl port-forward -n task-app-namespace svc/task-app-web 8080:80
# then open http://localhost:8080
```

### Step 8 (optional): Try autoscaling
- **HPA:** install metrics-server, then add `--set api.hpa.enabled=true` to the task-app command.
  ```bash
  helm upgrade --install metrics-server metrics-server \
    --repo https://kubernetes-sigs.github.io/metrics-server/ \
    -n kube-system --set 'args={--kubelet-insecure-tls}'   # this flag is for local only
  ```
- **KEDA:** install it, then add `--set sidekiq.keda.enabled=true`.
  ```bash
  helm upgrade --install keda keda --repo https://kedacore.github.io/charts -n keda --create-namespace
  ```

### Step 9: Remove
```bash
helm uninstall task-app redis postgres -n task-app-namespace
kubectl delete namespace task-app-namespace   # also deletes the disks and the data
```

---

## 4. Run on AWS (EKS)

**This costs money** (EKS, nodes, NAT Gateway, load balancer, disks, and RDS if Terraform creates it). Set a billing alert, and do the cleanup (step 10) the same day.

### Things to check before AWS

| # | Check | Why |
|---|-------|-----|
| 1 | Spelling mistakes fixed and local install works | It is cheaper to find errors locally |
| 2 | Nodes bigger than `t3.micro` | A `t3.micro` node can run only 4 pods. The app will stay `Pending` |
| 3 | EBS CSI driver installed | Without it the Postgres and Redis disks are never created |
| 4 | Public subnets tagged for load balancers | Without the tag the ALB is not created |
| 5 | AWS Load Balancer Controller installed | Terraform makes only its IAM role |
| 6 | Images built for `linux/amd64` and pushed to ECR | A Mac with an Apple chip builds `arm64`, which does not run on these nodes |
| 7 | `secrets/secret-aws.yaml` points to the in-cluster Postgres | `DATABASE_URL` host must be `postgres-service`, not RDS |
| 8 | All three releases in the same namespace | The short Service names only work there |
| 9 | Right `kubectl` context | Avoid installing on the wrong cluster |

In-cluster Postgres has no automatic backups or failover. It is fine for practice, not for production.

### Step 1: Change Terraform (checks 2, 3 and 4)

In `terraform/eks.tf`:
```hcl
instance_types = ["t3.medium"]   # was t3.micro
```

In `terraform/subnets.tf`, add one tag to `aws_subnet.rds_public`:
```hcl
"kubernetes.io/role/elb" = "1"
```

New file `terraform/ebs-csi.tf`:
```hcl
module "ebs_csi_role" {
  source  = "terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts-eks"
  version = "~> 5.52"

  role_name             = "task-app-ebs-csi"
  attach_ebs_csi_policy = true

  oidc_providers = {
    main = {
      provider_arn               = module.eks.oidc_provider_arn
      namespace_service_accounts = ["kube-system:ebs-csi-controller-sa"]
    }
  }
}

resource "aws_eks_addon" "ebs_csi" {
  cluster_name             = module.eks.cluster_name
  addon_name               = "aws-ebs-csi-driver"
  service_account_role_arn = module.ebs_csi_role.iam_role_arn
  depends_on               = [module.eks]
}
```

### Step 2: Create the infrastructure
```bash
cd ../../terraform
terraform init
terraform plan      # read it before you continue
terraform apply
cd ../k8s/helm

aws eks update-kubeconfig --region ap-southeast-2 --name task-app-eks
kubectl config current-context        # must show task-app-eks
kubectl get nodes
kubectl get csidriver ebs.csi.aws.com
```

### Step 3: Push the images to ECR
```bash
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REGISTRY=$ACCOUNT.dkr.ecr.ap-southeast-2.amazonaws.com

# only the first time
aws ecr create-repository --repository-name task-app-backend  --region ap-southeast-2
aws ecr create-repository --repository-name task-app-frontend --region ap-southeast-2

aws ecr get-login-password --region ap-southeast-2 | docker login --username AWS --password-stdin $REGISTRY

docker build --platform linux/amd64 -t $REGISTRY/task-app-backend:v1  ../../backend
docker build --platform linux/amd64 -t $REGISTRY/task-app-frontend:v1 ../../frontend
docker push $REGISTRY/task-app-backend:v1
docker push $REGISTRY/task-app-frontend:v1
```

### Step 4: Install the cluster tools (check 5)

**Load Balancer Controller**
```bash
ROLE_ARN=$(aws iam get-role --role-name task-app-lb-controller --query Role.Arn --output text)
VPC_ID=$(aws eks describe-cluster --name task-app-eks --region ap-southeast-2 \
  --query cluster.resourcesVpcConfig.vpcId --output text)

helm upgrade --install aws-load-balancer-controller aws-load-balancer-controller \
  --repo https://aws.github.io/eks-charts -n kube-system \
  --set clusterName=task-app-eks --set region=ap-southeast-2 --set vpcId=$VPC_ID \
  --set serviceAccount.name=aws-load-balancer-controller \
  --set-string 'serviceAccount.annotations.eks\.amazonaws\.com/role-arn'=$ROLE_ARN
```

**metrics-server (for HPA) and KEDA (for Sidekiq)**
```bash
helm upgrade --install metrics-server metrics-server \
  --repo https://kubernetes-sigs.github.io/metrics-server/ -n kube-system
helm upgrade --install keda keda --repo https://kedacore.github.io/charts -n keda --create-namespace
```

### Step 5: StorageClasses
Postgres uses `postgres-gp3`. Redis uses `gp3`, which you must create.

```bash
kubectl apply -f ../05_storageclass.yaml
kubectl apply -f - <<'EOF'
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: gp3
provisioner: ebs.csi.aws.com
parameters:
  type: gp3
  encrypted: "true"
reclaimPolicy: Delete
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
EOF
```

### Step 6: Namespace and Secret (check 7)
Your `secrets/secret-aws.yaml` needs the same keys as the local example, with a **strong** password.

```bash
kubectl create namespace task-app-namespace
kubectl apply -n task-app-namespace -f secrets/secret-aws.yaml
```

### Step 7: Check the charts
```bash
helm lint ./task_app -f task_app/values-aws.yaml
helm template task-app ./task_app -n task-app-namespace -f task_app/values-aws.yaml \
  --set image.backend.tag=v1 --set image.frontend.tag=v1 \
  | kubectl apply --dry-run=server -f -
```

### Step 8: Install
```bash
helm upgrade --install postgres ./postgres -n task-app-namespace -f postgres/values-aws.yaml
helm upgrade --install redis    ./redis    -n task-app-namespace -f redis/values-aws.yaml
kubectl get pods,pvc -n task-app-namespace     # wait: pods Ready, PVCs Bound

helm upgrade --install task-app ./task_app -n task-app-namespace \
  -f task_app/values-aws.yaml \
  --set image.backend.tag=v1 --set image.frontend.tag=v1
```

### Step 9: Test
```bash
kubectl get pods,hpa,scaledobject -n task-app-namespace
kubectl get ingress -n task-app-namespace
```
Copy the `ADDRESS` of the Ingress and open `http://<address>`. The load balancer needs 2 to 3 minutes.
This is plain HTTP. Do not enter any real data.

### Step 10: Clean up (stops the cost)
The order matters. The load balancer and the disks are made by Kubernetes, so Terraform does not know about them.

```bash
helm uninstall task-app -n task-app-namespace     # removes the load balancer; wait 2 minutes
helm uninstall redis postgres -n task-app-namespace
kubectl delete pvc --all -n task-app-namespace    # deletes the data
kubectl delete namespace task-app-namespace
cd ../../terraform && terraform destroy
```
Then look in the AWS console under **EC2 > Volumes** and **Load Balancers**. The `postgres-gp3` class uses `Retain`, so the Postgres volume stays (and costs money) until you delete it there.

---

## 5. Daily Helm commands
```bash
helm list -n task-app-namespace
helm history task-app -n task-app-namespace
helm rollback task-app 1 -n task-app-namespace
helm get values task-app -n task-app-namespace
helm get manifest task-app -n task-app-namespace
```

## 6. When something goes wrong

| What you see | Likely reason | Check |
|--------------|---------------|-------|
| `ErrImagePull` / `ImagePullBackOff` | Wrong image name or tag, or no access | `kubectl describe pod <pod>` |
| `CreateContainerConfigError` | Secret or ConfigMap name or key is wrong | `kubectl describe pod <pod>` |
| Pod `Pending` | No room on the node, or disk not created | `kubectl describe pod <pod>`, `kubectl get pvc` |
| Install hangs, then times out | Migration Job is waiting or failing | `kubectl logs job/rails-migration-job -c wait-for-postgres`, then without `-c` |
| `CrashLoopBackOff` | The app fails at start | `kubectl logs <pod> --previous` |
| Password error after you changed the Secret | Postgres keeps the first password on its disk | Delete the PVC (data is lost) or change it inside Postgres |
| `already exists` on install | Old plain-YAML resources are still there | Delete those first |

Add `-n task-app-namespace` to these `kubectl` commands.

## 7. Notes
- ConfigMap `task-app-configmap` is a Helm hook, so `helm uninstall` leaves it behind. Delete it by hand if you keep the namespace.
- The migration Job runs `db:seed` on every upgrade. Make sure your seeds are safe to run twice.

---

## 8. Logging and monitoring charts

| Folder | What it installs | Release | Namespace |
|--------|------------------|---------|-----------|
| `logging/` | Elasticsearch, Logstash, Kibana, Filebeat | `logging` | `task-app-logging` |
| `monitoring/` | Prometheus, kube-state-metrics, Grafana | `monitoring` | `task-app-monitoring` |

They replace the plain YAML in `../logging` and `../monitoring`, and the older `kibana/` chart
(`logging/` already includes Kibana).

**Memory:** logging asks for about 2.5 GiB and monitoring about 0.6 GiB. On Docker Desktop, give it
at least 8 GiB (**Settings > Resources**), or install only one of the two at a time.

### 8.1 If you already applied the plain YAML
Helm refuses to take over objects it did not create. Remove the old ones first.
**This deletes the stored logs, metrics and Grafana dashboards.** Export dashboards you want to keep.
```bash
helm list -A                       # is the old kibana chart installed? then: helm uninstall <name> -n <namespace>
kubectl delete -f ../logging/
kubectl delete -f ../monitoring/
kubectl get pvc -A                 # delete leftover Elasticsearch PVCs if you want a clean start
```

### 8.2 Local install
```bash
# logging
helm upgrade --install logging ./logging -n task-app-logging --create-namespace \
  -f logging/values-local.yaml

# monitoring: the Grafana password Secret must exist before the install
kubectl create namespace task-app-monitoring
kubectl apply -f ../monitoring/02_grafana_secret.yaml
helm upgrade --install monitoring ./monitoring -n task-app-monitoring \
  -f monitoring/values-local.yaml

kubectl get pods -n task-app-logging
kubectl get pods -n task-app-monitoring
```

| Tool | Address |
|------|---------|
| Kibana | http://kibana.localhost (needs the Ingress controller from section 3) |
| Grafana | http://grafana.localhost (user `admin`) |
| Prometheus | `kubectl port-forward svc/prometheus 9090 -n task-app-monitoring`, then http://localhost:9090/targets |

In Kibana, create a **Data View** with the pattern `task-app-logs-*`.

If your app runs in another namespace, add `--set appNamespace=<name>` to the logging command,
or Filebeat collects nothing.

### 8.3 AWS install
Do section 4 first. You need the EBS CSI driver and the `gp3` StorageClass (step 5).
The app plus these tools needs more room than three `t3.medium` nodes may give. Use `t3.large`,
or install one stack at a time.

```bash
helm upgrade --install logging ./logging -n task-app-logging --create-namespace \
  -f logging/values-aws.yaml

kubectl create namespace task-app-monitoring
kubectl apply -f ../monitoring/02_grafana_secret.yaml     # use a strong password
helm upgrade --install monitoring ./monitoring -n task-app-monitoring \
  -f monitoring/values-aws.yaml
```

There is **no Ingress on AWS** on purpose. Kibana and Prometheus have no login in this setup. Use:
```bash
kubectl port-forward svc/kibana 5601 -n task-app-logging
kubectl port-forward svc/grafana 3001:3000 -n task-app-monitoring
```

### 8.4 Check before installing
```bash
helm lint ./logging -f logging/values-local.yaml
helm template logging ./logging -n task-app-logging -f logging/values-local.yaml | less
helm template monitoring ./monitoring -n task-app-monitoring -f monitoring/values-local.yaml | less
```

### 8.5 Remove
```bash
helm uninstall logging -n task-app-logging
helm uninstall monitoring -n task-app-monitoring     # also deletes metrics and dashboards
kubectl delete pvc --all -n task-app-logging         # Helm keeps the Elasticsearch disk
```
On AWS, do this **before** `terraform destroy`.

### 8.6 What to learn from these charts
| Idea | Where to look |
|------|---------------|
| Keep a long config in a normal file and load it with `.Files.Get` | `logging/templates/logstash.yaml`, `monitoring/templates/prometheus.yaml` |
| `checksum` annotation restarts pods when the config changes | same files |
| Cluster-wide objects need unique names | `templates/filebeat-rbac.yaml`, `templates/rbac.yaml` |
| DaemonSet: one pod on every node | `logging/templates/filebeat.yaml` |
| StatefulSet disk (kept) vs. PVC in a chart (deleted on uninstall) | `elasticsearch.yaml` vs. `prometheus.yaml` |
