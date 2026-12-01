# Monitoring for the Task App (Prometheus + Grafana)

This folder adds monitoring to the local Kubernetes cluster, using plain YAML files
(no Helm), so you can see every object that is needed.

## 1. Why we need monitoring

`kubectl get pods` shows only the state **right now**. Monitoring also answers:

- How much CPU and memory did each pod use during the last hour?
- Did the autoscaler add pods when the load went up?
- Which pod is restarting again and again?

## 2. How the parts work together

```
kubelet / cAdvisor  (CPU, memory) ----+
                                      +--> Prometheus ----> Grafana ----> you
kube-state-metrics  (object status) --+   (collects and     (graphs)
                                           stores)
```

| Part                   | Job                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| **cAdvisor**           | Built into the kubelet on every node. Measures container CPU and memory. Nothing to install |
| **kube-state-metrics** | Reports the status of Kubernetes objects: replicas, restarts, autoscalers                   |
| **Prometheus**         | Reads ("scrapes") both sources every 30 seconds and stores the numbers                      |
| **Grafana**            | Asks Prometheus for the numbers and draws graphs                                            |

Prometheus **pulls** the data. The sources do not send it.

## 3. Why there are different kinds of objects

| Kind                          | What it is                        | Why we use it here                                             |
| ----------------------------- | --------------------------------- | -------------------------------------------------------------- |
| `Namespace`                   | A separate area in the cluster    | Keeps monitoring apart from the app, and easy to remove        |
| `Secret`                      | Stores sensitive values           | Holds the Grafana admin password, outside the Deployment file  |
| `ServiceAccount`              | The identity of a pod             | Lets Prometheus and kube-state-metrics call the Kubernetes API |
| `ClusterRole`                 | A list of allowed actions         | Says what may be read, across the whole cluster                |
| `ClusterRoleBinding`          | Connects a role to an identity    | Without it, the role gives nobody any permission               |
| `ConfigMap`                   | Stores normal settings            | Change settings without building a new image                   |
| `PersistentVolumeClaim` (PVC) | A request for disk space          | Keeps data when a pod is deleted or restarted                  |
| `Deployment`                  | Runs and replaces pods            | Starts a new pod if one fails                                  |
| `Service`                     | A fixed name and address for pods | Pods find each other by name, such as `prometheus:9090`        |

**Why a `ClusterRole` and not a `Role`?** A `Role` works inside one namespace. Nodes do
not belong to a namespace, and we also read objects from other namespaces.

**Why a `Deployment` and not a `StatefulSet`?** We run one copy of each tool with one disk.
A Deployment is enough for that.

**Why no `Ingress`?** We open the tools with `kubectl port-forward`, so they are reachable
only from your own machine.

## 4. The files

The number at the start of each name sets the order in which `kubectl` reads them.

| File                         | Creates                                                              | Purpose                        |
| ---------------------------- | -------------------------------------------------------------------- | ------------------------------ |
| `01_namespace.yaml`          | Namespace                                                            | The `task-app-monitoring` area |
| `02_grafana_secret.yaml`     | Secret                                                               | Grafana admin password         |
| `03_prometheus_rbac.yaml`    | ServiceAccount, ClusterRole, ClusterRoleBinding                      | Permissions for Prometheus     |
| `04_prometheus_config.yaml`  | ConfigMap                                                            | What Prometheus collects       |
| `05_prometheus.yaml`         | PVC, Deployment, Service                                             | Runs Prometheus                |
| `06_kube_state_metrics.yaml` | ServiceAccount, ClusterRole, ClusterRoleBinding, Deployment, Service | Runs kube-state-metrics        |
| `07_grafana.yaml`            | ConfigMap, PVC, Deployment, Service                                  | Runs Grafana                   |

Every namespaced object here must use `namespace: task-app-monitoring`.

### 01_namespace.yaml

Creates the namespace. It must exist first, because the other objects are placed inside it.

### 02_grafana_secret.yaml

Grafana reads the admin password from this Secret. `07_grafana.yaml` expects:

- name: `grafana-admin`
- namespace: `task-app-monitoring`
- key: `password`

Git ignores this file (the name contains `secret`), so it is **not** in the repository.
On a new machine, create it yourself:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: grafana-admin
  namespace: task-app-monitoring
type: Opaque
stringData:
  password: "<choose-a-strong-password>"
```

A Secret is only base64 encoded in the cluster, not strongly encrypted by default.
Never commit real passwords.

### 03_prometheus_rbac.yaml

RBAC means "role based access control". Pods get no read access to cluster data by default.

| Object                          | Role in this file                                                        |
| ------------------------------- | ------------------------------------------------------------------------ |
| `ServiceAccount prometheus`     | Identity of the Prometheus pod                                           |
| `ClusterRole prometheus`        | Allows `get`, `list`, `watch` on `nodes`, `nodes/proxy`, `nodes/metrics` |
| `ClusterRoleBinding prometheus` | Gives that role to that ServiceAccount                                   |

- `nodes` lets Prometheus find the nodes.
- `nodes/proxy` lets it read cAdvisor numbers through the API server. This is a powerful
  permission. Accept it for local learning, and review it before production use.
- The `namespace` under `subjects` must be the one where the ServiceAccount exists.
  If it is wrong, the file still applies, but Prometheus gets "forbidden" errors.

### 04_prometheus_config.yaml

The ConfigMap holds `prometheus.yml`.

| Setting                                   | Meaning                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| `scrape_interval: 30s`                    | Collect every 30 seconds                                               |
| `job_name`                                | A label for one group of sources                                       |
| `static_configs`                          | A fixed address: the `kube-state-metrics` Service on port 8080         |
| `kubernetes_sd_configs` with `role: node` | Find nodes automatically                                               |
| `scheme: https`, `tls_config`             | Use HTTPS and check the cluster certificate                            |
| `authorization`                           | Log in with the ServiceAccount token that Kubernetes mounts in the pod |
| `relabel_configs`                         | Change the address, so requests go through the API server to each node |

Two jobs are defined: one for kube-state-metrics and one for cAdvisor.

### 05_prometheus.yaml

| Object                  | Details                                                                  |
| ----------------------- | ------------------------------------------------------------------------ |
| PVC `prometheus-data`   | 5Gi disk for stored numbers. `ReadWriteOnce` means one node can mount it |
| Deployment `prometheus` | One pod                                                                  |
| Service `prometheus`    | Port 9090. Grafana uses this name                                        |

Important fields:

| Field                | Why                                                                                |
| -------------------- | ---------------------------------------------------------------------------------- |
| `strategy: Recreate` | Stops the old pod before starting the new one, so two pods never use the same data |
| `serviceAccountName` | Applies the permissions from file 03                                               |
| `securityContext`    | Runs as user 65534, not root. `fsGroup` lets that user write to the disk           |
| `args`               | Config file location, data folder, and keep data for 6 hours                       |
| `resources`          | `requests` is reserved for the pod. `limits` is the maximum                        |
| `readinessProbe`     | The Service sends traffic only when Prometheus is ready                            |
| `livenessProbe`      | Restarts the container if it stops responding                                      |
| `volumes`            | **Which** storage the pod has: the ConfigMap and the PVC                           |
| `volumeMounts`       | **Where** each volume appears inside the container                                 |

`volumes` is written at pod level. `volumeMounts` is written inside the container.
The names must match. The data folder in `args` must match the data mount path.

### 06_kube_state_metrics.yaml

| Object                                          | Details                                                                          |
| ----------------------------------------------- | -------------------------------------------------------------------------------- |
| ServiceAccount, ClusterRole, ClusterRoleBinding | Permission to `list` and `watch` pods, deployments, statefulsets and autoscalers |
| Deployment                                      | One small pod. It stores nothing, so it needs no disk                            |
| Service                                         | Port 8080, the address used in `prometheus.yml`                                  |

The `--resources=` argument and the ClusterRole must list the same object types.

### 07_grafana.yaml

| Object                          | Details                                                 |
| ------------------------------- | ------------------------------------------------------- |
| ConfigMap `grafana-datasources` | Adds Prometheus as a data source automatically at start |
| PVC `grafana-data`              | 1Gi disk for your dashboards and users                  |
| Deployment `grafana`            | One pod, running as user 472                            |
| Service `grafana`               | Port 3000                                               |

- The image name is `grafana/grafana`.
- `url: http://prometheus:9090` works because both are in the same namespace.
- `access: proxy` means the Grafana server calls Prometheus, not your browser.
- The password is applied when Grafana **first** creates its database. Changing the
  Secret later does not change the password, because the database is on the disk.

## 5. Run it

Run all commands from the project folder (`k8s-demo-app`).

### Check before applying

```bash
kubectl config current-context        # should be docker-desktop
kubectl apply -f k8s/monitoring/01_namespace.yaml
kubectl apply --dry-run=server -f k8s/monitoring/    # tests the files, changes nothing
```

A dry run finds wrong field names. It does **not** find wrong image names, wrong namespace
names inside `subjects`, wrong paths, or mistakes inside `prometheus.yml`.

### Apply

```bash
kubectl apply -f k8s/monitoring/
kubectl get pods,pvc,svc -n task-app-monitoring
kubectl rollout status deployment/prometheus -n task-app-monitoring
kubectl rollout status deployment/kube-state-metrics -n task-app-monitoring
kubectl rollout status deployment/grafana -n task-app-monitoring
```

`kubectl apply -f k8s/` does not include this folder, because it does not read subfolders.
`kubectl` skips this README.

### Open Prometheus

Keep this running:

```bash
kubectl port-forward svc/prometheus 9090 -n task-app-monitoring
```

Open <http://localhost:9090/targets>. Both jobs should show **UP**.

### Open Grafana

In another terminal:

```bash
kubectl port-forward svc/grafana 3001:3000 -n task-app-monitoring
```

Open <http://localhost:3001> and log in as `admin` with the password from your Secret.

### Build a dashboard

Choose **Dashboards, New, Add visualization, Prometheus**, then switch to **Code**.

| Panel                        | Query                                                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| CPU per pod                  | `sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="task-app-namespace", container!=""}[5m]))` |
| Memory per pod (unit: bytes) | `sum by (pod) (container_memory_working_set_bytes{namespace="task-app-namespace", container!=""})`          |
| Available copies             | `kube_deployment_status_replicas_available{namespace="task-app-namespace"}`                                 |
| Restarts in 1 hour           | `increase(kube_pod_container_status_restarts_total{namespace="task-app-namespace"}[1h])`                    |

## 6. After you change a file

```bash
kubectl apply -f k8s/monitoring/
```

Prometheus does not reload its config by itself here. After changing file 04:

```bash
kubectl rollout restart deployment/prometheus -n task-app-monitoring
```

## 7. Troubleshooting

| Problem                   | Command or check                                                          |
| ------------------------- | ------------------------------------------------------------------------- |
| Pod `Pending`             | `kubectl describe pod <pod> -n task-app-monitoring`                       |
| Pod `ImagePullBackOff`    | Check the image name in the Events section of `describe`                  |
| Pod `CrashLoopBackOff`    | `kubectl logs <pod> -n task-app-monitoring --previous`                    |
| Target `DOWN`             | Read the error on the targets page                                        |
| "forbidden" in logs       | Check the RBAC files and the namespace under `subjects`                   |
| Empty CPU or memory panel | Check the `cadvisor` target, then try the query without `, container!=""` |

## 8. Stop or remove

Stop the pods but keep the data:

```bash
kubectl scale deployment --all --replicas=0 -n task-app-monitoring
```

Start again:

```bash
kubectl scale deployment --all --replicas=1 -n task-app-monitoring
```

Remove everything. **This deletes the stored metrics and your dashboards.**

```bash
kubectl delete -f k8s/monitoring/
```
