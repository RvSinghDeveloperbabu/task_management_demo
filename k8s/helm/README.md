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

## 2. Run on your local machine (Docker Desktop)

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
  | kubectl apply --dry-run=server -f -
```

### Step 6: Install
```bash
helm upgrade --install postgres ./postgres -n task-app-namespace
helm upgrade --install redis    ./redis    -n task-app-namespace
kubectl get pods -n task-app-namespace       # wait until postgres-0 and redis-0 are Ready

helm upgrade --install task-app ./task_app -n task-app-namespace \
  -f task_app/values-local.yaml
```
`values-local.yaml` uses your local images (`task-app-backend:local` and `task-app-frontend:local`),
so no ECR login is needed. ECR tokens expire after 12 hours, which is why `ecr-secret` stops working.

**If the old plain-YAML objects are still in the cluster**, Helm stops with
`invalid ownership metadata`. Delete the old app objects first (not Postgres, Redis or the Secret):
```bash
kubectl delete deploy/rails-api-app deploy/rails-sidekiq-app deploy/task-app-web \
  svc/rails-api-service svc/task-app-web ingress/task-app-ingress hpa/rails-api-hpa \
  -n task-app-namespace
kubectl delete scaledobject rails-sidekiq-scaler -n task-app-namespace --ignore-not-found
```
If `postgres-0` and `redis-0` are already running and healthy, skip the two `helm upgrade` lines
for them and install only `task-app`.

### Step 7: Test
```bash
kubectl get pods,svc,ingress -n task-app-namespace
kubectl logs job/rails-migration-job -n task-app-namespace
```
Open http://localhost. Add a task. It should go `pending`, `processing`, `done`.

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

## 3. Run on AWS (EKS)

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

## 4. Daily Helm commands
```bash
helm list -n task-app-namespace
helm history task-app -n task-app-namespace
helm rollback task-app 1 -n task-app-namespace
helm get values task-app -n task-app-namespace
helm get manifest task-app -n task-app-namespace
```

## 5. When something goes wrong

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

## 6. Notes
- ConfigMap `task-app-configmap` is a Helm hook, so `helm uninstall` leaves it behind. Delete it by hand if you keep the namespace.
- The migration Job runs `db:seed` on every upgrade. Make sure your seeds are safe to run twice.

---

## 7. Logging and monitoring charts

| Folder | What it installs | Release | Namespace |
|--------|------------------|---------|-----------|
| `logging/` | Elasticsearch, Logstash, Kibana, Filebeat | `logging` | `task-app-logging` |
| `monitoring/` | Prometheus, kube-state-metrics, Grafana | `monitoring` | `task-app-monitoring` |

They replace the plain YAML in `../logging` and `../monitoring`, and the older `kibana/` chart
(`logging/` already includes Kibana).

**Memory:** logging asks for about 2.5 GiB and monitoring about 0.6 GiB. On Docker Desktop, give it
at least 8 GiB (**Settings > Resources**), or install only one of the two at a time.

### 7.1 If you already applied the plain YAML
Helm refuses to take over objects it did not create. Remove the old ones first.
**This deletes the stored logs, metrics and Grafana dashboards.** Export dashboards you want to keep.
```bash
helm list -A                       # is the old kibana chart installed? then: helm uninstall <name> -n <namespace>
kubectl delete -f ../logging/
kubectl delete -f ../monitoring/
kubectl get pvc -A                 # delete leftover Elasticsearch PVCs if you want a clean start
```

### 7.2 Local install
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
| Kibana | http://kibana.localhost (needs the Ingress controller from section 2, step 3) |
| Grafana | http://grafana.localhost (user `admin`) |
| Prometheus | `kubectl port-forward svc/prometheus 9090 -n task-app-monitoring`, then http://localhost:9090/targets |

In Kibana, create a **Data View** with the pattern `task-app-logs-*`.

If your app runs in another namespace, add `--set appNamespace=<name>` to the logging command,
or Filebeat collects nothing.

### 7.3 AWS install
Do section 3 first. You need the EBS CSI driver and the `gp3` StorageClass (step 5).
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

### 7.4 Check before installing
```bash
helm lint ./logging -f logging/values-local.yaml
helm template logging ./logging -n task-app-logging -f logging/values-local.yaml | less
helm template monitoring ./monitoring -n task-app-monitoring -f monitoring/values-local.yaml | less
```

### 7.5 Remove
```bash
helm uninstall logging -n task-app-logging
helm uninstall monitoring -n task-app-monitoring     # also deletes metrics and dashboards
kubectl delete pvc --all -n task-app-logging         # Helm keeps the Elasticsearch disk
```
On AWS, do this **before** `terraform destroy`.

### 7.6 What to learn from these charts
| Idea | Where to look |
|------|---------------|
| Keep a long config in a normal file and load it with `.Files.Get` | `logging/templates/logstash.yaml`, `monitoring/templates/prometheus.yaml` |
| `checksum` annotation restarts pods when the config changes | same files |
| Cluster-wide objects need unique names | `templates/filebeat-rbac.yaml`, `templates/rbac.yaml` |
| DaemonSet: one pod on every node | `logging/templates/filebeat.yaml` |
| StatefulSet disk (kept) vs. PVC in a chart (deleted on uninstall) | `elasticsearch.yaml` vs. `prometheus.yaml` |

---

## 8. Important commands to check things

All of these only read. They change nothing. Set the namespace once to save typing:
```bash
export NS=task-app-namespace
```

### 8.1 Quick health check (run these first)
```bash
kubectl config current-context                    # which cluster am I on? (docker-desktop = local)
helm list -A                                      # which releases exist, and are they "deployed"?
kubectl get pods -n $NS                           # all pods should be Running and READY 1/1
kubectl get svc,ingress,hpa,scaledobject -n $NS   # services, web address, autoscalers
kubectl get pvc -n $NS                            # disks should be "Bound"
```

| What you see | Meaning |
|--------------|---------|
| `Running` and `1/1` | Healthy |
| `Pending` | No room on the node, or its disk is not ready |
| `ImagePullBackOff` / `ErrImagePull` | The image cannot be downloaded (wrong name, or expired ECR login) |
| `CrashLoopBackOff` | The app starts and stops again and again. Read the logs |
| `CreateContainerConfigError` | A Secret or ConfigMap name or key is missing |
| `Completed` | A finished job or pod. This is normal |

### 8.2 Test the app from the web
```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost/            # frontend page (200)
curl -s http://localhost/api/info                                     # real answer from the API
curl -s http://localhost/api/tasks                                    # latest tasks
```
`/api/info` should show `"failed":0` and `"enqueued":0` when nothing is waiting.

**Careful:** `http://localhost/health` and `/ready` do **not** reach the API. The Ingress sends them to the
frontend, which returns its normal page with code 200. This looks healthy but tests nothing. To test the API itself:
```bash
kubectl port-forward svc/rails-api-service 3000:80 -n $NS     # keep it running, use a new terminal
curl localhost:3000/health        # alive
curl localhost:3000/ready         # ready (503 if Postgres or Redis is down)
```

### 8.3 Look inside a pod that is not healthy
```bash
kubectl describe pod <pod-name> -n $NS                  # read the "Events" part at the bottom
kubectl logs <pod-name> -n $NS --tail=100               # the last 100 log lines
kubectl logs <pod-name> -n $NS --previous               # logs from before the last crash
kubectl logs deploy/rails-api-app -n $NS --tail=100     # same, without looking up the pod name
kubectl logs job/rails-migration-job -n $NS             # migration result (only for about 5 minutes)
kubectl get events -n $NS --sort-by=.lastTimestamp | tail -20
kubectl get events -n $NS --field-selector type=Warning
```

### 8.4 Check Postgres and Redis
```bash
kubectl exec redis-0 -n $NS -- redis-cli ping                    # answer: PONG
kubectl exec redis-0 -n $NS -- redis-cli llen queue:default      # jobs waiting for Sidekiq
kubectl exec postgres-0 -n $NS -- sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'   # "accepting connections"
kubectl get endpoints postgres-service redis-service rails-api-service task-app-web -n $NS
```
An empty `ENDPOINTS` column means the Service finds no ready pod. The selector or the pod labels are wrong, or the pod is not ready.

### 8.5 Check the settings that reached the pod
```bash
kubectl get cm task-app-configmap -n $NS -o yaml                       # no passwords in here
kubectl exec deploy/rails-api-app -n $NS -- env | grep -E 'REDIS_URL|RAILS_LOG_LEVEL|BACKEND_URL'
kubectl get secret task-app-secret -n $NS -o go-template='{{range $k,$v := .data}}{{$k}}{{"\n"}}{{end}}'   # key NAMES only
kubectl get deploy -n $NS -o custom-columns=NAME:.metadata.name,IMAGE:.spec.template.spec.containers[0].image
```
Do not print secret values on screen, and never paste them into chat or Git.

### 8.6 Check Helm
```bash
helm status task-app -n $NS              # state of the release
helm history task-app -n $NS             # every revision, and which one failed
helm get values task-app -n $NS          # the values you set (extra --set flags show here)
helm get values task-app -n $NS --all    # all values, including the defaults
helm get manifest task-app -n $NS        # the YAML Helm really installed
helm lint ./task_app -f task_app/values-local.yaml
helm template task-app ./task_app -n $NS -f task_app/values-local.yaml | less   # print only, nothing is installed
```

### 8.7 Check the chart on the cluster before installing
```bash
helm template task-app ./task_app -n $NS -f task_app/values-local.yaml \
  | kubectl apply --dry-run=server -f -
```
The cluster checks every field name and rejects mistakes, but creates nothing.
(`helm lint` passes even with misspelled field names, so always do this too.)

### 8.8 Autoscaling
```bash
kubectl get hpa -n $NS                              # API CPU against the 70% target
kubectl get hpa -n $NS -w                           # watch it live (stop with Ctrl+C)
kubectl get scaledobject -n $NS                     # READY and ACTIVE should be True
kubectl describe hpa rails-api-hpa -n $NS           # why it scaled up or down
kubectl top pods -n $NS                             # CPU and memory use (needs metrics-server)
kubectl get pods -n $NS -w                          # watch pods appear and disappear
```
KEDA scales Sidekiq down only after a cool-down time (about 5 minutes), so extra pods stay for a while.

### 8.9 Restart and roll back
```bash
kubectl rollout status deploy/rails-api-app -n $NS      # wait until the new pods are ready
kubectl rollout restart deploy/rails-api-app deploy/rails-sidekiq-app -n $NS   # restart after a new image
kubectl rollout history deploy/rails-api-app -n $NS
helm rollback task-app 1 -n $NS                         # go back to revision 1
```

### 8.10 Check access and tools
```bash
kubectl auth can-i list pods -n $NS          # do I have permission?
kubectl get crd | grep keda                  # is KEDA installed?
kubectl get pods -n ingress-nginx            # is the Ingress controller running?
kubectl top nodes                            # is the node out of memory or CPU?
kubectl describe node docker-desktop | sed -n '/Allocated resources/,/Events/p'
docker images | grep task-app                # which local images exist?
```

### 8.11 Logging and monitoring stacks
```bash
kubectl get pods -n task-app-logging
kubectl get pods -n task-app-monitoring
kubectl exec -n task-app-logging elasticsearch-0 -- curl -s localhost:9200/_cluster/health?pretty
kubectl exec -n task-app-logging elasticsearch-0 -- curl -s 'localhost:9200/_cat/indices?v'
kubectl port-forward svc/prometheus 9090 -n task-app-monitoring     # then open localhost:9090/targets
```

### 8.12 AWS only
```bash
aws sts get-caller-identity                                   # which AWS account am I using?
aws eks update-kubeconfig --region ap-southeast-2 --name task-app-eks
kubectl get nodes -o wide
kubectl get storageclass
kubectl get csidriver ebs.csi.aws.com                         # needed for the Postgres and Redis disks
kubectl get ingress -n $NS                                    # ADDRESS is the load balancer name
kubectl logs -n kube-system deploy/aws-load-balancer-controller --tail=50   # why no load balancer?
aws ecr describe-images --repository-name task-app-backend --region ap-southeast-2
```
