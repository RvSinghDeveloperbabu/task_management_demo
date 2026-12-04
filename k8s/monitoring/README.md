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

**Why no `Ingress` at first?** We start with `kubectl port-forward`, because it is the
simplest way to learn and needs no extra file. Later you can add an optional Ingress for
Grafana, so you can open it without `port-forward` (see "Open Grafana without port-forward").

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
| `08_grafana_ingress.yaml`    | Ingress (optional, not created yet)                                  | Opens Grafana without port-forward |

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

### Open Grafana without port-forward (Ingress)

`port-forward` stops when you close the terminal. An **Ingress** is a rule that says "if the
web address is `grafana.localhost`, send the traffic to the Grafana Service". Your cluster
already has the **ingress-nginx** controller (class `nginx`) on `localhost:80`, so you only
add one rule file.

**Status:** this file is optional and **not created yet**.

File `k8s/monitoring/08_grafana_ingress.yaml`:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: grafana-ingress
  namespace: task-app-monitoring
spec:
  ingressClassName: nginx
  rules:
    - host: grafana.localhost
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: grafana
                port:
                  number: 3000
```

| Setting                   | Meaning                                                                    |
| ------------------------- | -------------------------------------------------------------------------- |
| `namespace`               | Must be the **same namespace** as the Service (`task-app-monitoring`)      |
| `ingressClassName: nginx` | Use the ingress-nginx controller that is already installed                 |
| `host: grafana.localhost` | The web address. `*.localhost` goes to your own machine, no `/etc/hosts` edit is needed |
| `path: /` with `Prefix`   | Every page goes to Grafana                                                 |
| `backend.service`         | The Service `grafana` on port `3000`                                       |

```bash
kubectl apply --dry-run=server -f k8s/monitoring/08_grafana_ingress.yaml   # check only
kubectl apply -f k8s/monitoring/08_grafana_ingress.yaml
kubectl get ingress -n task-app-monitoring
```

Open <http://grafana.localhost> and log in as before. You can stop the Grafana `port-forward`.

- The task app keeps working. Its Ingress matches any host, and this rule matches only
  `grafana.localhost`.
- **Prometheus:** it has no login, so keep it on `port-forward`.
- To remove it: `kubectl delete -f k8s/monitoring/08_grafana_ingress.yaml`

### Build a dashboard

A **panel** is one graph. A **dashboard** is a page that holds several panels.

Queries are typed in Grafana or Prometheus, **not** in the terminal.

#### Add a panel

1. Open the menu (top left) and choose **Dashboards, New, New dashboard**.
2. Click **Add visualization** and choose **Prometheus**. For the next panels, use
   **Add, Visualization** on the dashboard.
3. In the query area, switch from **Builder** to **Code**.
4. Paste the query and click **Run queries**.
5. Open **Options** under the query, set **Legend** to **Custom**, and type the legend text.
6. In the right-side box, set the **Title**. Use **Search options** to find **Unit**,
   **Decimals** and other settings.
7. Click **Back to dashboard**.

To change a panel later, hover over it, open its menu (three dots) and choose **Edit**.

#### Panel 1: Pod count per Deployment

```promql
kube_deployment_status_replicas_available{namespace="task-app-namespace"}
```

| Setting  | Value            |
| -------- | ---------------- |
| Title    | `Running copies` |
| Legend   | `{{deployment}}` |
| Decimals | `0`              |

Postgres is not listed here, because it is a StatefulSet and not a Deployment.

#### Panel 2: Total running pods

```promql
sum(kube_pod_status_phase{namespace="task-app-namespace", phase="Running"})
```

| Setting            | Value                                                          |
| ------------------ | -------------------------------------------------------------- |
| Visualization type | **Stat** (change **Time series** at the top of the right side) |
| Title              | `Total running pods`                                           |
| Decimals           | `0`                                                            |

This counts every running pod in the app namespace, including Postgres.

#### Panel 3: CPU per pod

```promql
sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="task-app-namespace", pod!=""}[2m])) * 1000
```

| Setting  | Value                               |
| -------- | ----------------------------------- |
| Title    | `CPU per pod`                       |
| Legend   | `{{pod}}`                           |
| Unit     | Type `suffix:m` and press **Enter** |
| Decimals | `0`                                 |

The result is in millicores, the same `m` as in the YAML files. `1000m` is one CPU core.

For the API pods:

| CPU shown | Meaning                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------- |
| `175m`    | Autoscaler target: 70% of the 250m request. A higher **average** across the API pods adds a pod |
| `250m`    | CPU reserved for each API pod                                                                   |
| `1000m`   | CPU limit. The pod is slowed down if it needs more                                              |

These numbers come from the current API settings. Update them if you change the request,
limit or target.

#### Panel 4: Memory per pod

```promql
sum by (pod) (container_memory_working_set_bytes{namespace="task-app-namespace", pod!=""})
```

| Setting | Value                |
| ------- | -------------------- |
| Title   | `Memory per pod`     |
| Legend  | `{{pod}}`            |
| Unit    | **Data, bytes(IEC)** |

Grafana then shows MiB or GiB automatically. These match `Mi` and `Gi` in the YAML files.
Choose **bytes(SI)** if you prefer MB and GB (1 MB = 1,000,000 bytes).

#### Panel 5 (optional): Restarts in the last hour

```promql
sum by (pod) (increase(kube_pod_container_status_restarts_total{namespace="task-app-namespace"}[1h]))
```

Use the title `Restarts in 1 hour` and the legend `{{pod}}`.

#### Make the list under a graph easier to read

In **Search options**, type `legend`. Set **Mode** to **Table**, and **Values** to
`Last *` and `Max`. Each pod then has its own row.

#### Save the dashboard

1. Click **Save dashboard**, name it `Task App`, and click **Save**.
2. At the top right, set the time range to **Last 15 minutes** and refresh to **10s**.
3. To keep a backup, use **Export** and save the JSON file.

On Docker Desktop, the CPU and memory data has a `pod` label but no `container` label.
This is why the queries use `pod!=""`. A removed pod can stay on these two graphs for a
few minutes.

More panels, custom queries and other features are in sections 9 to 11.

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
| Empty CPU or memory panel | Check the `cadvisor` target, and filter with `pod!=""`, not `container`   |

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

## 9. More panels to add later

Add each one as described in "Add a panel". The **Type** column is the visualization type
at the top of the right side.

### Autoscaling

**API CPU as the autoscaler sees it** (Time series, unit: Percent 0-100)

```promql
kube_horizontalpodautoscaler_status_target_metric{namespace="task-app-namespace", horizontalpodautoscaler="rails-api-hpa", metric_target_type="utilization"}
```

**API CPU target**, to add as a second query on the same panel

```promql
kube_horizontalpodautoscaler_spec_target_metric{namespace="task-app-namespace", horizontalpodautoscaler="rails-api-hpa"}
```

**Pods the autoscaler wants** (Time series, legend `{{horizontalpodautoscaler}}`)

```promql
kube_horizontalpodautoscaler_status_desired_replicas{namespace="task-app-namespace"}
```

**Maximum pods allowed**, to compare with the panel above

```promql
kube_horizontalpodautoscaler_spec_max_replicas{namespace="task-app-namespace"}
```

**Estimated waiting Sidekiq jobs** (Time series or Stat)

```promql
kube_horizontalpodautoscaler_status_target_metric{namespace="task-app-namespace", horizontalpodautoscaler="keda-hpa-rails-sidekiq-scaler"} * on (horizontalpodautoscaler) kube_horizontalpodautoscaler_status_current_replicas{namespace="task-app-namespace", horizontalpodautoscaler="keda-hpa-rails-sidekiq-scaler"}
```

This is the average per pod that KEDA reports, multiplied by the number of pods. It is an
estimate of the `default` queue, not an exact live count.

### Resource use compared with settings

**CPU as a percentage of the request** (unit: Percent 0-100, legend `{{pod}}`)

```promql
sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="task-app-namespace", pod!=""}[2m])) / sum by (pod) (kube_pod_container_resource_requests{namespace="task-app-namespace", resource="cpu"}) * 100
```

**Memory as a percentage of the limit** (unit: Percent 0-100, legend `{{pod}}`)

```promql
sum by (pod) (container_memory_working_set_bytes{namespace="task-app-namespace", pod!=""}) / sum by (pod) (kube_pod_container_resource_limits{namespace="task-app-namespace", resource="memory"}) * 100
```

Near 100%, the pod risks being killed for using too much memory (`OOMKilled`).

**CPU slowed down by the limit** (unit: Percent 0-100, legend `{{pod}}`)

```promql
sum by (pod) (rate(container_cpu_cfs_throttled_periods_total{namespace="task-app-namespace", pod!=""}[5m])) / sum by (pod) (rate(container_cpu_cfs_periods_total{namespace="task-app-namespace", pod!=""}[5m])) * 100
```

A high value means the CPU limit is too low for the work.

**Top 3 pods by memory** (Bar gauge, unit: bytes IEC)

```promql
topk(3, sum by (pod) (container_memory_working_set_bytes{namespace="task-app-namespace", pod!=""}))
```

**Disk writes per pod** (unit: bytes/sec, legend `{{pod}}`)

```promql
sum by (pod) (rate(container_fs_writes_bytes_total{namespace="task-app-namespace", pod!=""}[2m]))
```

### Health

**Pods by state** (Time series, legend `{{phase}}`)

```promql
sum by (phase) (kube_pod_status_phase{namespace="task-app-namespace"})
```

**Pods that are not ready** (Table). Finished pods, such as an old load test pod, are
listed too.

```promql
sum by (pod) (kube_pod_status_ready{namespace="task-app-namespace", condition="false"}) > 0
```

**Copies that are unavailable** (Stat, legend `{{deployment}}`)

```promql
kube_deployment_status_replicas_unavailable{namespace="task-app-namespace"}
```

**Postgres ready** (Stat). `1` means ready.

```promql
kube_statefulset_status_replicas_ready{namespace="task-app-namespace"}
```

**Why a container stopped last time** (Table)

```promql
sum by (pod, reason) (kube_pod_container_status_last_terminated_reason{namespace="task-app-namespace"}) > 0
```

**Why a container is waiting** (Table). "No data" is good: nothing is waiting.

```promql
sum by (pod, reason) (kube_pod_container_status_waiting_reason{namespace="task-app-namespace"}) > 0
```

**Out of memory events in 1 hour** (Time series, legend `{{pod}}`)

```promql
sum by (pod) (increase(container_oom_events_total{namespace="task-app-namespace", pod!=""}[1h]))
```

**Pod age in hours** (Table)

```promql
(time() - kube_pod_start_time{namespace="task-app-namespace"}) / 3600
```

### The whole node and monitoring itself

**Node CPU used** (Gauge, unit: Percent 0-100)

```promql
sum(rate(container_cpu_usage_seconds_total{id="/"}[2m])) / sum(machine_cpu_cores) * 100
```

**Node memory used** (Gauge, unit: Percent 0-100)

```promql
sum(container_memory_working_set_bytes{id="/"}) / sum(machine_memory_bytes) * 100
```

**Are the sources reachable?** (Stat, legend `{{job}}`). `1` is up and `0` is down.

```promql
up
```

**Time taken to collect data** (unit: seconds, legend `{{job}}`)

```promql
scrape_duration_seconds
```

## 10. Write your own queries

The query language is called **PromQL**. Try queries in **Explore** (Grafana menu) first,
because nothing needs to be saved there.

### The parts of a query

```text
sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="task-app-namespace"}[2m]))
|            |    |                                  |                              |
group        |    metric name                        filter by labels               time window
             function
```

| Part   | Meaning                                         |
| ------ | ----------------------------------------------- |
| Metric | The name of one measured thing                  |
| Label  | A detail about it, such as `pod` or `namespace` |
| Filter | `{...}` keeps only the lines you want           |
| Window | `[2m]` takes the values from the last 2 minutes |

### Two types of metrics

| Type    | Behaviour        | Name often ends with  | How to use it                   |
| ------- | ---------------- | --------------------- | ------------------------------- |
| Gauge   | Goes up and down | `_bytes`, `_replicas` | Use it directly                 |
| Counter | Only goes up     | `_total`              | Wrap it in `rate` or `increase` |

A counter starts again from zero when a container restarts. `rate` and `increase` handle
this.

### Filters

| Symbol | Meaning                | Example                  |
| ------ | ---------------------- | ------------------------ |
| `=`    | equals                 | `phase="Running"`        |
| `!=`   | does not equal         | `pod!=""`                |
| `=~`   | matches a pattern      | `pod=~"rails-api-app.*"` |
| `!~`   | does not match pattern | `pod!~"load.*"`          |

### Useful functions

| Function                            | Result                       |
| ----------------------------------- | ---------------------------- |
| `rate(x[2m])`                       | Average increase per second  |
| `increase(x[1h])`                   | Total increase in the window |
| `sum`, `avg`, `max`, `min`, `count` | Combine several lines        |
| `by (pod)`                          | Keep one line for each pod   |
| `topk(3, x)`                        | The 3 largest                |
| `max_over_time(x[1h])`              | Highest value in the window  |
| `avg_over_time(x[1h])`              | Average value in the window  |
| `x > 100`                           | Show only lines above 100    |
| `+ - * /`                           | Calculate, such as `/ 1024`  |

### Build a query step by step

Run each step and look at the change.

1. Start with the metric name:

   ```promql
   container_memory_working_set_bytes
   ```

2. Keep only the app pods:

   ```promql
   container_memory_working_set_bytes{namespace="task-app-namespace", pod!=""}
   ```

3. Make one line per pod:

   ```promql
   sum by (pod) (container_memory_working_set_bytes{namespace="task-app-namespace", pod!=""})
   ```

4. Show it in MiB (in this case leave the panel unit empty):

   ```promql
   sum by (pod) (container_memory_working_set_bytes{namespace="task-app-namespace", pod!=""}) / 1024 / 1024
   ```

5. Show only pods above 100 MiB:

   ```promql
   sum by (pod) (container_memory_working_set_bytes{namespace="task-app-namespace", pod!=""}) / 1024 / 1024 > 100
   ```

### Find metric and label names

- In the query area, click **Metrics browser**, or start typing and pick a suggestion.
- To see the labels of a metric, run its name alone and switch on **Table view**.
- To list all metrics that begin with the same words:

```promql
count by (__name__) ({__name__=~"kube_deployment_.*"})
```

### Common mistakes

| Mistake                              | Fix                                                   |
| ------------------------------------ | ----------------------------------------------------- |
| Filtering with `container` for CPU   | Use `pod` on Docker Desktop                           |
| Window shorter than `[1m]`           | Data arrives every 30s. Use `[2m]` or more            |
| A counter shows a line only going up | Wrap it in `rate`                                     |
| Dividing two results gives nothing   | Group both sides the same way, such as `sum by (pod)` |
| `rate(sum(x)[2m])`                   | Use `rate` first, then `sum`: `sum(rate(x[2m]))`      |

## 11. Other things to try in Grafana

### A pod drop-down on the dashboard

1. Open the dashboard, click **Edit**, then **Settings**, **Variables**, **Add variable**.
2. Type: **Query**. Name: `pod`. Data source: **Prometheus**.
3. Query type: **Label values**. Label: `pod`. Metric: `kube_pod_info`.
4. Add the label filter `namespace = task-app-namespace`.
5. Turn on **Multi-value** and **Include All option**, then save the dashboard.
6. Use the variable in a query:

```promql
sum by (pod) (container_memory_working_set_bytes{namespace="task-app-namespace", pod=~"$pod"})
```

### More features

| Feature     | What it does                                    | Where                                |
| ----------- | ----------------------------------------------- | ------------------------------------ |
| Thresholds  | Colors a value when it passes a number          | Panel settings, **Thresholds**       |
| Rows        | Groups panels, such as "Health" and "Resources" | Dashboard, **Add**, **Row**          |
| Annotations | Marks an event on graphs, such as a deployment  | Click on a graph, **Add annotation** |
| Alerts      | Warns you when a query passes a limit           | Menu, **Alerting**, **Alert rules**  |
| Import      | Loads a dashboard made by other people          | **Dashboards**, **New**, **Import**  |

- A first alert to try: memory as a percentage of the limit is above 90 for 5 minutes.
  Alerts are visible in Grafana. Sending email or chat messages needs more setup.
- Imported dashboards may show empty panels here, because they can expect labels or data
  sources that this setup does not have.

### Data that is not collected yet

| You want to see                      | What must be added                                       |
| ------------------------------------ | -------------------------------------------------------- |
| Requests per second, errors, speed   | Metrics from Rails (a metrics gem) or from the ingress   |
| Exact Sidekiq queues and failed jobs | A Sidekiq exporter (the Sidekiq web page shows them now) |
| Database connections and queries     | `postgres_exporter`                                      |
| Redis memory and commands            | `redis_exporter`                                         |
| Node disk space                      | `node-exporter`                                          |
| Network traffic for each pod         | Not available from this Docker Desktop setup             |
| Logs                                 | ELK, the next stage                                      |

An **exporter** is a small program that offers data in the form Prometheus can read. After
deploying one, add a job to `prometheus.yml` in file 04, for example:

```yaml
      - job_name: redis
        static_configs:
          - targets: ["redis-exporter.task-app-namespace:9121"]
```

Then apply the file and restart Prometheus (section 6).

### Keep data longer

Prometheus keeps only **6 hours** of data, so graphs cannot show older times. To keep
more, change `--storage.tsdb.retention.time` in file 05, such as `2d`, and watch the 5Gi
disk.
