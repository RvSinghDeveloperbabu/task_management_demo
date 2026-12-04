# Filebeat

Files: `05_filebeat_rbac.yaml` and `06_filebeat.yaml`. Back to the [overview](README.md).

> **Status:** this document describes the setup **as it is today**. The owner will make some
> changes later. See [Changes planned for later](#12-changes-planned-for-later).

## 1. What it is and why we use it

Filebeat is a small program that **collects log files** and sends them on. In this project it
reads the log files of the app pods and sends every new line to Logstash.

It also adds details to each line: which pod, which container, which namespace.

## 2. How logs get to files

Your apps print their logs to the screen (stdout and stderr). Kubernetes does not show them
anywhere else: the container runtime **saves that output in files on the node**.

```text
Pod prints a line
   v
/var/lib/docker/containers/<id>/<id>-json.log     the real file
   ^  linked from
/var/log/pods/<namespace>_<pod>_<id>/<container>/0.log
   ^  linked from
/var/log/containers/<pod>_<namespace>_<container>-<id>.log     the name Filebeat reads
```

The files in `/var/log/containers` are **links** (symlinks). The name of each file holds the
pod name, the namespace and the container name. We use that to pick only the app namespace.

## 3. Why a DaemonSet

The log files are on **each node**. A collector has to run on every node to read them. A
`DaemonSet` starts exactly one pod on every node, and starts one more when a node is added.
Here there is one node, so there is one Filebeat pod.

## 4. What the files create

### `05_filebeat_rbac.yaml` (permissions)

| Object               | Name       | Why                                                                 |
| -------------------- | ---------- | ------------------------------------------------------------------- |
| `ServiceAccount`     | `filebeat` | The identity of the Filebeat pod                                    |
| `ClusterRole`        | `filebeat` | The list of things Filebeat may read                                |
| `ClusterRoleBinding` | `filebeat` | Gives that list to that identity. Without it, the role does nothing |

RBAC means "role based access control". A pod has no right to read cluster information by
default.

| Rule              | Resources                     | Verbs                  | Why                                                                                 |
| ----------------- | ----------------------------- | ---------------------- | ----------------------------------------------------------------------------------- |
| Core group (`""`) | `namespaces`, `pods`, `nodes` | `get`, `watch`, `list` | To look up which pod, namespace and node a log file belongs to                      |
| Group `apps`      | `replicasets`                 | `get`, `watch`, `list` | A pod is owned by a ReplicaSet, which belongs to a Deployment. This finds the owner |

- The verbs are **read only**. Filebeat cannot change anything.
- It is a `ClusterRole`, because pods exist in all namespaces and nodes belong to no
  namespace.
- The `namespace` under `subjects` must be the one where the ServiceAccount exists
  (`task-app-logging`). A wrong value still applies, but Filebeat then gets "forbidden".

### `06_filebeat.yaml` (the collector)

| Object      | Name              | Why                                            |
| ----------- | ----------------- | ---------------------------------------------- |
| `ConfigMap` | `filebeat-config` | Holds `filebeat.yml`, the settings of Filebeat |
| `DaemonSet` | `filebeat`        | Runs one Filebeat pod on each node             |

## 5. `filebeat.yml`, line by line

```yaml
filebeat.inputs:
  - type: filestream
    id: task-app-container-logs
    paths:
      # Only the logs of the app namespace (the file name contains it)
      - /var/log/containers/*_task-app-namespace_*.log
    prospector.scanner.symlinks: true
    parsers:
      - container: ~

processors:
  - add_kubernetes_metadata:
      host: ${NODE_NAME}
      matchers:
        - logs_path:
            logs_path: /var/log/containers/

output.logstash:
  hosts: ["logstash:5044"]
```

### Input

| Setting                       | Meaning                                                                                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type: filestream`            | The input type for reading files                                                                                                                     |
| `id`                          | A **unique name** for this input. Filebeat saves how far it has read under this name. Changing it makes Filebeat read the files again from the start |
| `paths`                       | Which files to read. `*` means anything. Because the namespace is part of the file name, only `task-app-namespace` logs are read                     |
| `prospector.scanner.symlinks` | Follow links. The files in `/var/log/containers` are links, so without this Filebeat would read nothing                                              |
| `parsers: container`          | The runtime saves each line inside a small JSON wrapper. This unwraps it and gives the real message, the time and the stream                         |

**Why only the app namespace?** If Filebeat also read the `task-app-logging` namespace, its
own logs and the logs of Logstash would be collected and create **more logs**, again and
again. To collect other namespaces, add more lines under `paths`, but never the logging
namespace.

### Processor

| Setting                   | Meaning                                                                                            |
| ------------------------- | -------------------------------------------------------------------------------------------------- |
| `add_kubernetes_metadata` | Asks the Kubernetes API about each file and adds the pod, container, namespace, labels and node    |
| `host: ${NODE_NAME}`      | Only ask about pods on this node. The value comes from the environment variable of the same name   |
| `matchers: logs_path`     | Tells Filebeat how to find the pod from the file name. The files start with `/var/log/containers/` |

### Output

`output.logstash` sends the events to `logstash:5044`, which is the `logstash` Service from
file 04. Filebeat waits for an answer for each batch, and sends it again if no answer comes.

## 6. The DaemonSet, line by line

| Setting                     | Value                      | Meaning                                                                                     |
| --------------------------- | -------------------------- | ------------------------------------------------------------------------------------------- |
| `serviceAccountName`        | `filebeat`                 | Uses the permissions from file 05                                                           |
| `image`                     | `filebeat:8.19.7`          | Same version as the other tools                                                             |
| `args`                      | `-c /etc/filebeat.yml -e`  | Use that config file. `-e` writes Filebeat's own log to the screen, so `kubectl logs` works |
| `securityContext.runAsUser` | `0`                        | Runs as **root**. The log files belong to root, so a normal user cannot read them           |
| `allowPrivilegeEscalation`  | `false`                    | The process cannot gain more rights than it has now                                         |
| Env `NODE_NAME`             | from `spec.nodeName`       | Kubernetes fills in the name of the node where the pod runs. Used in the config             |
| `requests`                  | `50m` CPU, `100Mi` memory  | Reserved                                                                                    |
| `limits`                    | `500m` CPU, `300Mi` memory | Maximum. At the time of writing it used about 200 MiB                                       |

### Volumes

| Volume             | Type      | Path in the pod                          | Why                                                                                                                                                                    |
| ------------------ | --------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`           | ConfigMap | `/etc/filebeat.yml` (one file)           | `subPath: filebeat.yml` puts only that file there, and does not hide the rest of `/etc`                                                                                |
| `data`             | hostPath  | `/usr/share/filebeat/data`               | Filebeat's notebook: how far each file was read. It stays on the node, so a restart does not resend old lines. `DirectoryOrCreate` creates the folder if it is missing |
| `varlog`           | hostPath  | `/var/log` (read only)                   | The links in `/var/log/containers` and `/var/log/pods`                                                                                                                 |
| `dockercontainers` | hostPath  | `/var/lib/docker/containers` (read only) | The real log files that the links point to. Without this, the links are broken                                                                                         |

- A `hostPath` shows a folder of the **node** inside the pod. Here the node is the Docker
  Desktop virtual machine.
- `defaultMode: 0640` sets the permission of the config file. Filebeat refuses a config file
  that other users can write to.

## 7. Run it

Run these from the `k8s-demo-app` folder. Logstash should already be running.

```bash
kubectl apply -f k8s/logging/05_filebeat_rbac.yaml
kubectl apply -f k8s/logging/06_filebeat.yaml
kubectl rollout status daemonset/filebeat -n task-app-logging --timeout=10m
kubectl logs ds/filebeat -n task-app-logging --tail=20
```

The first time, Filebeat sends **all the log lines that already exist** for the app pods. This
can be many lines (hundreds of thousands in this project), and Elasticsearch puts them in
daily indexes by the date of each line.

### What the logs mean

Filebeat writes JSON lines. Useful messages:

| Message                                                         | Meaning                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `Connection to backoff(async(tcp://logstash:5044)) established` | It connected to Logstash                                                  |
| `Non-zero metrics in the last 30s`                              | A report every 30 seconds. The numbers show events sent and acknowledged  |
| Lines about harvesters                                          | A harvester is one reader for one file. They appear when files are opened |
| `"log.level":"error"`                                           | A problem. Read the message                                               |

## 8. Test it

Make the app write logs, then check that they arrive. Keep the Elasticsearch port-forward
running (`kubectl port-forward svc/elasticsearch 9200 -n task-app-logging`).

```bash
curl -s "http://localhost/api/tasks?per_page=1" > /dev/null
curl "http://localhost:9200/task-app-logs-*/_count?pretty"
curl "http://localhost:9200/task-app-logs-*/_search?q=kubernetes.namespace:task-app-namespace&size=3&filter_path=hits.total,hits.hits._source.message,hits.hits._source.kubernetes.pod.name&pretty"
```

Check one pod per node:

```bash
kubectl get ds filebeat -n task-app-logging
kubectl get pods -n task-app-logging -o wide | grep filebeat
```

## 9. Change the settings

The settings are in a ConfigMap, and **Filebeat does not reload them by itself**.

```bash
kubectl apply -f k8s/logging/06_filebeat.yaml
kubectl rollout restart daemonset/filebeat -n task-app-logging
kubectl rollout status daemonset/filebeat -n task-app-logging --timeout=10m
```

Because the notebook (`data`) stays on the node, the restart continues from the same place.
No lines are lost and none are sent twice.

## 10. Troubleshooting

| Problem                                   | Check or fix                                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pod `ContainerCreating`                   | The image is still downloading                                                                                                                       |
| No logs arrive                            | `kubectl logs ds/filebeat -n task-app-logging --tail=50`. Look for errors, then check Logstash                                                       |
| `connection refused` to `logstash:5044`   | Logstash is not ready yet. Filebeat retries by itself                                                                                                |
| `permission denied` on log files          | Filebeat must run as root (`runAsUser: 0`)                                                                                                           |
| Lines arrive without pod names            | The RBAC files are missing or wrong. Check file 05 and the namespace under `subjects`                                                                |
| Pod names are there but logs are empty    | The `paths` pattern does not match. The file name must contain `_task-app-namespace_`                                                                |
| Config error at start                     | `kubectl logs ds/filebeat -n task-app-logging`. A wrong indent in `filebeat.yml` is the usual reason                                                 |
| Old lines were not sent after a reinstall | The notebook on the node remembers them. Change the `id` of the input to read the files again (this creates duplicates if the old data still exists) |
| `OOMKilled`                               | Memory over 300Mi. Raise `limits.memory`                                                                                                             |
| Logs of one pod are missing               | Is the pod in `task-app-namespace`? Only that namespace is collected                                                                                 |

## 11. Things to know

- **Security.** Filebeat runs as root and can read all log files of the node, including those
  of other namespaces. The folders are mounted read-only, and it can only read (not change)
  Kubernetes objects. Keep this for local use, or review it before production.
- **Docker Desktop.** The paths `/var/log` and `/var/lib/docker/containers` are inside the
  Docker virtual machine, not on your Mac. On another cluster the log folder may be
  different (for example when it uses containerd, where the files are only in `/var/log/pods`).
- **Rotation.** The runtime keeps old log files only for a short time. Lines written while
  Filebeat was stopped for a long time may be gone.
- **At least once.** Filebeat can send a line more than once after a failure, but it does
  not lose lines that were already written to the file.

## 12. Changes planned for later

The project owner plans to make **some changes** later. They are **not done yet**, and this
document describes the setup **as it is today**.

| Change                                       | Status      | Notes                                                           |
| -------------------------------------------- | ----------- | --------------------------------------------------------------- |
| The owner's own changes (to be described)    | To be added | The owner will write these here when they are decided           |
| Convert to **Helm**                          | Planned     | Plain Kubernetes first, then Helm                               |
| Collect more namespaces (such as monitoring) | Idea        | Add paths. Never add `task-app-logging`                         |
| Use Filebeat autodiscover and hints          | Idea        | Lets each Deployment choose its own log format with annotations |
| Add a toleration                             | Idea        | Needed only if the cluster has several nodes with taints        |
| Use a TLS and password for Logstash          | Idea        | With the rest of the security work                              |

"Idea" means it was discussed. It is **not** a decision.
