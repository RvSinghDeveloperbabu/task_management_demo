# Logging for the Task App (Elasticsearch, Logstash, Kibana, Filebeat)

This folder adds central logging to the local Kubernetes cluster. It uses plain YAML files
(no Helm), so you can see every object that is needed.

Each tool has its own detailed document:

| Tool          | Document                             | YAML files                                  |
| ------------- | ------------------------------------ | ------------------------------------------- |
| Elasticsearch | [elasticsearch.md](elasticsearch.md) | `02_elasticsearch.yaml`                     |
| Kibana        | [kibana.md](kibana.md)               | `03_kibana.yaml`                            |
| Logstash      | [logstash.md](logstash.md)           | `04_logstash.yaml`                          |
| Filebeat      | [filebeat.md](filebeat.md)           | `05_filebeat_rbac.yaml`, `06_filebeat.yaml` |

This file explains the whole picture. Read it first.

> **Status:** this document describes the setup **as it is today**. The owner will make some
> changes later. See [section 14](#14-changes-planned-for-later).

## 1. Why we need central logging

`kubectl logs <pod>` shows the log of **one pod at a time**, and the log is gone when the pod
is deleted. With autoscaling, pods are created and removed all the time. Central logging
answers questions like these:

- Which pod handled this request, and what did it print?
- How long did each Sidekiq job take, and which jobs were slow?
- Which web requests returned an error (status 400 or higher), and when?
- What happened in a pod that no longer exists?

Monitoring (Prometheus and Grafana, in the `monitoring` folder) tells you **that** something
is wrong. Logs help you find **why**.

## 2. How the parts work together

```text
App pods (task-app-namespace)
   |  print logs to the screen (stdout and stderr)
   v
Log files on the node  (/var/log/containers/...)
   |  read by
   v
Filebeat  ----->  Logstash  ----->  Elasticsearch  ----->  Kibana  ----->  you
(collects)        (cleans,          (stores and             (search and
                   splits)           searches)               graphs)
DaemonSet         Deployment        StatefulSet             Deployment
                  port 5044         port 9200               port 5601
```

| Part              | Job                                                                           | Kubernetes kind |
| ----------------- | ----------------------------------------------------------------------------- | --------------- |
| **Filebeat**      | Reads the log files of the app pods and adds the pod name, namespace and more | DaemonSet       |
| **Logstash**      | Receives the logs, splits lines into fields, removes noise                    | Deployment      |
| **Elasticsearch** | Stores the logs on a disk and searches them very fast                         | StatefulSet     |
| **Kibana**        | The web page where you search and draw graphs                                 | Deployment      |

The data **moves forward** (Filebeat pushes to Logstash, Logstash pushes to Elasticsearch).
Kibana is different: it **asks** Elasticsearch for data when you open a page.

## 3. Why four tools, and is Logstash really needed?

Filebeat can send logs **directly** to Elasticsearch. For a small cluster that is often
enough, and it saves about 1 GB of memory.

We use Logstash here to **learn the full ELK stack**, and because it gives one central place
to clean logs (parse, rename, drop) without touching Filebeat or the apps.

| Choice                                | Good                               | Not so good                   |
| ------------------------------------- | ---------------------------------- | ----------------------------- |
| Filebeat to Elasticsearch             | Fewer parts, less memory           | Little cleaning power         |
| Filebeat to Logstash to Elasticsearch | Strong cleaning, one central place | One more part, about 1 GB RAM |

## 4. The files

The number at the start of each name sets the order in which `kubectl` reads them.

| File                    | Creates                                         | Purpose                            |
| ----------------------- | ----------------------------------------------- | ---------------------------------- |
| `01_namespace.yaml`     | Namespace                                       | The `task-app-logging` area        |
| `02_elasticsearch.yaml` | Service (headless), StatefulSet, disk (PVC)     | Stores the logs                    |
| `03_kibana.yaml`        | Deployment, Service                             | The web page                       |
| `04_logstash.yaml`      | ConfigMap, Deployment, Service                  | Cleans the logs                    |
| `05_filebeat_rbac.yaml` | ServiceAccount, ClusterRole, ClusterRoleBinding | Permission to read pod information |
| `06_filebeat.yaml`      | ConfigMap, DaemonSet                            | Collects the logs                  |
| `07_kibana_ingress.yaml` | Ingress (optional, see section 8)              | Opens Kibana without port-forward  |

`kubectl apply -f k8s/` does **not** include this folder, because it does not read
subfolders. `kubectl` skips the `.md` files.

## 5. Why there are different kinds of objects

| Kind                    | What it is                         | Where we use it and why                                                    |
| ----------------------- | ---------------------------------- | -------------------------------------------------------------------------- |
| `Namespace`             | A separate area in the cluster     | Keeps logging apart from the app and monitoring, easy to remove            |
| `StatefulSet`           | Runs pods that keep data           | Elasticsearch: a stable name and its own disk                              |
| `PersistentVolumeClaim` | A request for disk space           | Created from the StatefulSet. Keeps logs after a pod restart               |
| `Deployment`            | Runs pods and replaces failed ones | Kibana and Logstash: they keep no data of their own                        |
| `DaemonSet`             | One pod on every node              | Filebeat: the log files are on each node, so a collector must be there     |
| `Service`               | A fixed name for pods              | Pods find each other by name, such as `logstash:5044`                      |
| `ConfigMap`             | Stores normal settings             | The Logstash pipeline and the Filebeat settings can change without a build |
| `ServiceAccount`        | The identity of a pod              | Filebeat uses it to call the Kubernetes API                                |
| `ClusterRole`           | A list of allowed actions          | What Filebeat may read, in all namespaces                                  |
| `ClusterRoleBinding`    | Connects a role to an identity     | Without it, the role gives nobody any permission                           |

Elasticsearch uses a **headless** Service (`clusterIP: None`). It has no single address of
its own; its name points straight to the pod. A StatefulSet needs such a Service for its
stable pod names (`elasticsearch-0`).

## 6. Resources

From the YAML files:

| Part          | CPU request | Memory request    | CPU limit | Memory limit      | Java memory (heap) |
| ------------- | ----------- | ----------------- | --------- | ----------------- | ------------------ |
| Elasticsearch | 250m        | 1Gi               | 1         | 1536Mi            | 512 MB             |
| Kibana        | 200m        | 512Mi             | 1         | 1Gi               | 512 MB (Node.js)   |
| Logstash      | 200m        | 768Mi             | 1         | 1Gi               | 512 MB             |
| Filebeat      | 50m         | 100Mi             | 500m      | 300Mi             | -                  |
| **Total**     | **700m**    | **about 2.4 GiB** | -         | **about 3.8 GiB** | -                  |

- A **request** is the amount reserved for the pod. A **limit** is the most it may use.
  A pod that goes over its memory limit is killed (`OOMKilled`).
- Use measured on 2026-12-04 (it changes with time): Elasticsearch 1241Mi, Logstash 722Mi,
  Kibana 599Mi, Filebeat 199Mi. Check yours with `kubectl top pod -n task-app-logging`.
- The images are large (Elasticsearch about 1.5 GB, Logstash about 1.5 GB). Download them
  before the first start, so pods do not wait in `ContainerCreating`:

```bash
docker pull docker.elastic.co/elasticsearch/elasticsearch:8.19.7
docker pull docker.elastic.co/kibana/kibana:8.19.7
docker pull docker.elastic.co/logstash/logstash:8.19.7
docker pull docker.elastic.co/beats/filebeat:8.19.7
```

All four tools use the **same version** (8.19.7). Keep them the same when you upgrade.

## 7. Run it

Run all commands from the project folder (`k8s-demo-app`).

### Order

| Step | File                    | Why this order                                  |
| ---- | ----------------------- | ----------------------------------------------- |
| 1    | `01_namespace.yaml`     | Everything else is placed inside it             |
| 2    | `02_elasticsearch.yaml` | The store must exist before anything sends data |
| 3    | `03_kibana.yaml`        | Kibana connects to Elasticsearch                |
| 4    | `04_logstash.yaml`      | Logstash connects to Elasticsearch              |
| 5    | `05` and `06` Filebeat  | Last, so logs have somewhere to go              |

`kubectl apply -f k8s/logging/` handles this order for you, because it reads files by name.

### Check before applying

```bash
kubectl config current-context                          # should be docker-desktop
kubectl apply -f k8s/logging/01_namespace.yaml
kubectl apply --dry-run=server -f k8s/logging/          # tests the files, changes nothing
```

A dry run finds wrong field names. It does **not** find a wrong image name, a wrong
pipeline, or a wrong `filebeat.yml`.

### Apply

```bash
kubectl apply -f k8s/logging/
kubectl rollout status statefulset/elasticsearch -n task-app-logging --timeout=10m
kubectl rollout status deployment/kibana -n task-app-logging --timeout=10m
kubectl rollout status deployment/logstash -n task-app-logging --timeout=10m
kubectl rollout status daemonset/filebeat -n task-app-logging --timeout=10m
kubectl get pods,svc,pvc -n task-app-logging
```

Expected: four pods `1/1 Running` and one disk `Bound`.

## 8. Open the tools

Each command keeps running, so use one terminal for each.

```bash
kubectl port-forward svc/elasticsearch 9200 -n task-app-logging
kubectl port-forward svc/kibana 5601 -n task-app-logging
```

- Elasticsearch: <http://localhost:9200> (JSON answers, use `curl`)
- Kibana: <http://localhost:5601> (the web page)

### Open Kibana without port-forward (Ingress)

`port-forward` must be started again every time, and it stops when the terminal closes. An
**Ingress** is a better way. It is a rule that says "if the web address is
`kibana.localhost`, send the traffic to the Kibana Service".

Your cluster already has the **ingress-nginx** controller (class `nginx`). It listens on
`localhost:80` and already serves the task app. You only add one rule file.

**Status:** this file is optional and is **not created yet**. Create it when you are ready.

File `k8s/logging/07_kibana_ingress.yaml`:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: kibana-ingress
  namespace: task-app-logging
spec:
  ingressClassName: nginx
  rules:
    - host: kibana.localhost
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: kibana
                port:
                  number: 5601
```

What each part means:

| Setting                      | Meaning                                                                          |
| ---------------------------- | -------------------------------------------------------------------------------- |
| `namespace`                  | Must be the **same namespace** as the Service (`task-app-logging`)               |
| `ingressClassName: nginx`    | Use the ingress-nginx controller that is already installed                       |
| `host: kibana.localhost`     | The web address. Your Mac and browser send `*.localhost` to your own machine, so no `/etc/hosts` edit is needed |
| `path: /` with `Prefix`      | Every page under this address goes to Kibana                                     |
| `backend.service`            | The Service `kibana` on port `5601`                                              |

Steps:

```bash
kubectl apply --dry-run=server -f k8s/logging/07_kibana_ingress.yaml   # check only
kubectl apply -f k8s/logging/07_kibana_ingress.yaml
kubectl get ingress -n task-app-logging
```

Then open <http://kibana.localhost>. You can stop the Kibana `port-forward`.

- The task app keeps working. Its Ingress matches any host, and this rule matches only
  `kibana.localhost`. The more specific name wins.
- **Do not add Elasticsearch to an Ingress.** It has no password (security is off).
- Kibana has no login either. This is fine on your own Mac. Before using it on a real server,
  turn on security first (see section 15).
- To remove it: `kubectl delete -f k8s/logging/07_kibana_ingress.yaml`

## 9. Check that it works

| Check                 | Command or action                                                       | Good result                      |
| --------------------- | ----------------------------------------------------------------------- | -------------------------------- |
| Elasticsearch is up   | `curl "http://localhost:9200/_cluster/health?pretty"`                   | `green` or `yellow`              |
| Logs are arriving     | `curl "http://localhost:9200/task-app-logs-*/_count?pretty"`            | A count that grows               |
| Filebeat is connected | `kubectl logs ds/filebeat -n task-app-logging --tail=20`                | A line with `established`        |
| Logstash is running   | `kubectl logs deployment/logstash -n task-app-logging --tail=10`        | `Pipelines running`              |
| Kibana shows the logs | Open Discover and choose `task-app-logs-*` (see [kibana.md](kibana.md)) | Log lines in the last 15 minutes |

To make new logs, open the app at <http://localhost> and click around, or run:

```bash
curl -s "http://localhost/api/tasks?per_page=1" > /dev/null
```

## 10. The journey of one log line

This is a real line from the web server (nginx) pod:

```text
10.1.1.44 - test [04/Dec/2026:11:21:51 +0000] "GET /api/tasks?page=1 HTTP/1.1" 304 0 "http://localhost/" "Mozilla/5.0 ..." "192.168.65.1"
```

| Stage              | What happens                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 1. The pod         | nginx prints the line. The container runtime saves it in a file on the node                                                    |
| 2. Filebeat        | Reads the new line. Adds `kubernetes.pod.name`, `kubernetes.namespace`, `container.id`, `stream`, `log.file.path` and more     |
| 3. Logstash, clean | Removes the new line at the end. Removes fields we do not need                                                                 |
| 4. Logstash, split | Because the pod name starts with `task-app-web`, it splits the text into `client_ip`, `http_method`, `url_path`, `http_status` |
| 5. Logstash, drop  | If the browser name starts with `kube-probe`, it is a health check, so the line is thrown away                                 |
| 6. Elasticsearch   | Saves the rest in the index `task-app-logs-2026.12.04`, named after the date of the log line                                   |
| 7. Kibana          | You search `http_status >= 400` and see the line                                                                               |

## 11. Fields you can search

Filebeat adds these to every line:

| Field                       | Meaning                                         |
| --------------------------- | ----------------------------------------------- |
| `message`                   | The log text                                    |
| `@timestamp`                | When the line was written                       |
| `kubernetes.pod.name`       | The pod, such as `rails-api-app-cc9457d8-xtxp4` |
| `kubernetes.container.name` | The container in the pod                        |
| `kubernetes.namespace`      | The namespace                                   |
| `kubernetes.labels.app`     | The `app` label of the pod                      |
| `kubernetes.node.name`      | The node                                        |
| `stream`                    | `stdout` or `stderr`                            |

Logstash adds these (only for the pods named in the second column):

| Field             | Pod type  | Example                       | Type   |
| ----------------- | --------- | ----------------------------- | ------ |
| `client_ip`       | nginx     | `10.1.1.44`                   | text   |
| `remote_user`     | nginx     | `test`                        | text   |
| `http_method`     | nginx     | `GET`                         | text   |
| `url_path`        | nginx     | `/api/tasks?page=1`           | text   |
| `http_status`     | nginx     | `304`                         | number |
| `response_bytes`  | nginx     | `0`                           | number |
| `referrer`        | nginx     | `http://localhost/`           | text   |
| `user_agent_text` | nginx     | `Mozilla/5.0 ...`             | text   |
| `forwarded_for`   | nginx     | `192.168.65.1`                | text   |
| `request_id`      | Rails API | `e726bbc2-da40-...`           | text   |
| `rails_message`   | Rails API | `Completed 200 OK in 1ms ...` | text   |
| `job_class`       | Sidekiq   | `TaskProcessorJob`            | text   |
| `job_id`          | Sidekiq   | `c07c34ad2722dd8d...`         | text   |
| `job_seconds`     | Sidekiq   | `35.013`                      | number |
| `log_level`       | Sidekiq   | `INFO`                        | text   |
| `job_event`       | Sidekiq   | `start` or `done`             | text   |

Redis and Postgres logs get only the Filebeat fields.

**Text fields have two forms.** `kubernetes.pod.name` is for word search. The copy
`kubernetes.pod.name.keyword` holds the **whole value** and is the one to use for exact
filters, wildcards on names, and graphs. Number fields (`http_status`, `job_seconds`) can be
compared with `>` and `<`.

## 12. Disk and old data

- Elasticsearch writes one index for each day: `task-app-logs-2026.12.04`. The day comes from
  the **log line**, not from the time it arrived. Old lines that Filebeat sent on its first
  start went into older indexes (back to `2026.11.29`).
- Nothing deletes old logs automatically. Today all indexes together are about 175 MB.
- The disk is declared as 5Gi. On **Docker Desktop** this number is only a label: the real
  limit is the free space of Docker's own disk. On **AWS (EBS)** it is a real limit.
- See the sizes, and remove a day you do not need (this is permanent):

```bash
curl "http://localhost:9200/_cat/indices/task-app-logs-*?v&s=index"
curl -X DELETE "http://localhost:9200/task-app-logs-2026.11.29"
```

## 13. Known points about the current setup

| Point                                                   | What it means                                                                                                                                |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Cluster health is **yellow**                            | Every log index asks for one extra copy (replica), but there is only one node. This is normal here. See [elasticsearch.md](elasticsearch.md) |
| Logstash still has the `http` test input on port 8080   | It was added only for testing. It is planned for removal. See [logstash.md](logstash.md)                                                     |
| Some Rails health lines remain                          | Rails prints three lines for each health check. Two are dropped, but `Completed 200 OK in 1ms` has no path, so it stays                      |
| Old logs were imported                                  | Filebeat reads files from the start the first time. Logs back to 2026-11-29 are in Elasticsearch                                             |
| Only the `task-app-namespace` logs are collected        | Monitoring and logging pods are not collected. This also avoids a loop where logging logs itself                                             |
| A ConfigMap change needs a restart                      | Logstash and Filebeat do not reload their settings by themselves                                                                             |
| Elasticsearch uses about 80 percent of its memory limit | Watch it with `kubectl top pod`. A pod over the limit is killed                                                                              |

## 14. Changes planned for later

The project owner plans to make **some changes** to this setup later. They are **not done
yet**. This document and the tool documents describe the setup **as it is today**. When a
change is made, update the matching document.

| Change                                                 | Status      | Notes                                                                    |
| ------------------------------------------------------ | ----------- | ------------------------------------------------------------------------ |
| The owner's own changes (to be described by the owner) | To be added | The owner will write these here when they are decided                    |
| Convert the app and these tools to **Helm**            | Planned     | Stated by the owner. Plain Kubernetes comes first, to learn every object |
| Remove the Logstash `http` test input                  | Idea        | Delete the `http` block, the 8080 ports and restart Logstash             |
| Remove the yellow health state                         | Idea        | Set `number_of_replicas` to 0 for the log indexes                        |
| Turn on Elasticsearch security (password and HTTPS)    | Idea        | Needed before this is used outside a local machine                       |
| Delete old log indexes automatically                   | Idea        | Use an index lifecycle policy                                            |

"Idea" means it was discussed. It is **not** a decision.

## 15. Security notes

| Point                                            | Why it matters                                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Elasticsearch has `xpack.security.enabled=false` | No password and no HTTPS. Any pod in the cluster can read or delete the logs. Use only on your Mac |
| Ingress is only for Kibana, and only on `localhost` | Elasticsearch stays inside the cluster (`port-forward` only). Kibana has no login, so never expose it outside your Mac |
| Filebeat runs as **root** and reads node folders | Log collectors need this to read the files. The folders are mounted **read-only**                  |
| Logs may contain private data                    | Request URLs, user names and IP addresses are stored. Do not share the index                       |
| The Sidekiq user name appears in web logs        | `remote_user` shows who opened the Sidekiq page. The password is **not** logged                    |

## 16. Troubleshooting

| Problem                       | Check                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------- |
| Pod stays `ContainerCreating` | The image is still downloading. `kubectl describe pod <pod> -n task-app-logging`  |
| Pod `Pending`                 | Not enough memory or CPU. `kubectl describe pod <pod>`, then `kubectl top node`   |
| Pod `OOMKilled`               | The memory limit is too small. See the tool document                              |
| Pod `CrashLoopBackOff`        | `kubectl logs <pod> -n task-app-logging --previous`                               |
| Kibana says "not ready yet"   | Elasticsearch is down or still starting                                           |
| Discover shows nothing        | Time range too short, wrong data view, or no new logs. See [kibana.md](kibana.md) |
| New fields are missing        | Refresh the fields of the data view in Kibana                                     |
| Logs stopped arriving         | Check Filebeat, then Logstash, then Elasticsearch, in that order                  |
| Whole stack is slow           | `kubectl top pod -n task-app-logging`. Lower the app load or raise Docker memory  |

## 17. Stop or remove

Stop the three servers but keep the data. Filebeat is a DaemonSet and cannot be scaled to
zero, so delete its file to stop it (it remembers where it stopped).

```bash
kubectl scale statefulset/elasticsearch deployment/kibana deployment/logstash --replicas=0 -n task-app-logging
kubectl delete -f k8s/logging/06_filebeat.yaml
```

Start again:

```bash
kubectl scale statefulset/elasticsearch deployment/kibana deployment/logstash --replicas=1 -n task-app-logging
kubectl apply -f k8s/logging/06_filebeat.yaml
```

Remove everything. **This deletes the namespace, the disk and all stored logs.**

```bash
kubectl delete -f k8s/logging/
```

Filebeat keeps a small note of how far it has read each file in `/var/lib/filebeat-data` on
the node. After a full removal, a new Filebeat will **not** send the old lines again. To
read the files again from the start, change the `id` of the input in `06_filebeat.yaml`.
