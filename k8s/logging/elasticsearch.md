# Elasticsearch

File: `02_elasticsearch.yaml`. Back to the [overview](README.md).

> **Status:** this document describes the setup **as it is today**. The owner will make some
> changes later. See [Changes planned for later](#12-changes-planned-for-later).

## 1. What it is and why we use it

Elasticsearch is a search engine and database for text. In this project it **stores every
log line** and finds lines very fast, such as "all Sidekiq jobs that took more than 30
seconds in the last hour".

Everything else (Filebeat, Logstash, Kibana) depends on it, so it is the first tool we start.

## 2. Words you will see

| Word     | Simple meaning                                                      | In this project                                 |
| -------- | ------------------------------------------------------------------- | ----------------------------------------------- |
| Document | One saved item, written as JSON. Here: one log line with its fields | One line of one pod                             |
| Index    | A group of documents, like a table in a database                    | One for each day: `task-app-logs-2026.12.04`    |
| Field    | One value inside a document                                         | `message`, `job_seconds`, `kubernetes.pod.name` |
| Mapping  | The list of field types (text, number, date)                        | Guessed by Elasticsearch                        |
| Shard    | A piece of an index                                                 | 1 piece for each index                          |
| Replica  | An extra copy of a shard, on **another** node, for safety           | Wanted (1), but not possible on one node        |
| Node     | One running Elasticsearch server                                    | 1 (`elasticsearch-0`)                           |
| Cluster  | A group of nodes that work together                                 | 1 node, named `task-app-logging`                |

## 3. What the file creates

| Object                  | Name                                    | Why                                                                     |
| ----------------------- | --------------------------------------- | ----------------------------------------------------------------------- |
| `Service` (headless)    | `elasticsearch`                         | The name `http://elasticsearch:9200`, used by Logstash and Kibana       |
| `StatefulSet`           | `elasticsearch` (pod `elasticsearch-0`) | Runs the server with a stable name and its own disk                     |
| `PersistentVolumeClaim` | `elasticsearch-data-elasticsearch-0`    | Made from `volumeClaimTemplates`. A 5Gi disk that stays after a restart |

**Why a StatefulSet and not a Deployment?** A database needs a stable identity and its own
disk. If the pod is replaced, the new `elasticsearch-0` gets **the same disk** back. A
Deployment pod would get no promise about that.

**Why a headless Service?** `clusterIP: None` means the Service has no address of its own.
The name `elasticsearch` points straight to the pod. A StatefulSet needs this kind of
Service (`serviceName: elasticsearch`) to give pods stable names.

## 4. The configuration, line by line

### Service

| Setting     | Value                | Meaning                                   |
| ----------- | -------------------- | ----------------------------------------- |
| `clusterIP` | `None`               | Headless: the name points to the pod      |
| `selector`  | `app: elasticsearch` | Send traffic to pods that have this label |
| `ports`     | `9200`               | The HTTP port of Elasticsearch            |

### StatefulSet

| Setting                 | Value                  | Meaning                                                        |
| ----------------------- | ---------------------- | -------------------------------------------------------------- |
| `serviceName`           | `elasticsearch`        | The headless Service above                                     |
| `replicas`              | `1`                    | One server. More would need more settings and much more memory |
| `selector` and `labels` | `app: elasticsearch`   | The StatefulSet owns the pods with this label                  |
| `image`                 | `elasticsearch:8.19.7` | Same version as Kibana, Logstash and Filebeat                  |

### Security context (the user of the container)

| Setting        | Value  | Meaning                                                          |
| -------------- | ------ | ---------------------------------------------------------------- |
| `runAsUser`    | `1000` | Runs as the `elasticsearch` user                                 |
| `runAsNonRoot` | `true` | Refuses to start as root. Elasticsearch does not allow root      |
| `fsGroup`      | `1000` | Gives group 1000 access to the disk, so the user can write to it |

### Environment settings

In the official image, an environment variable becomes a setting. `discovery.type` becomes
`discovery.type` in `elasticsearch.yml`.

| Variable                 | Value               | Why                                                                                                                            |
| ------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `discovery.type`         | `single-node`       | Runs alone. Without it, Elasticsearch looks for other servers to form a cluster and fails to start                             |
| `cluster.name`           | `task-app-logging`  | A name for the cluster. It appears in health answers                                                                           |
| `xpack.security.enabled` | `"false"`           | Turns off password and HTTPS. **Local learning only.** Version 8 turns security on by default                                  |
| `xpack.ml.enabled`       | `"false"`           | Turns off machine learning. Saves memory. We do not use it                                                                     |
| `node.store.allow_mmap`  | `"false"`           | Normally Elasticsearch needs the Linux setting `vm.max_map_count` at 262144. This avoids changing the node, at some speed cost |
| `ES_JAVA_OPTS`           | `-Xms512m -Xmx512m` | Java memory (heap): start size and maximum size are the same, 512 MB                                                           |

Numbers in YAML must be written in quotes for environment variables: `"false"`, not `false`.

**The memory rule.** The heap should be at most half of the container memory. The rest is
used by Elasticsearch outside the heap and by the operating system to cache files. Here the
heap is 512 MB, the request is 1Gi and the limit is 1536Mi.

### Resources

| Setting           | Value    | Meaning                                    |
| ----------------- | -------- | ------------------------------------------ |
| `requests.cpu`    | `250m`   | A quarter of a CPU core is reserved        |
| `requests.memory` | `1Gi`    | 1 GiB is reserved                          |
| `limits.cpu`      | `1`      | At most one full core                      |
| `limits.memory`   | `1536Mi` | Over this, the pod is killed (`OOMKilled`) |

### Health checks (probes)

| Probe            | Check                                     | Timing                    | Why                                                                                                    |
| ---------------- | ----------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `startupProbe`   | TCP connect to 9200                       | Every 10s, up to 30 times | Gives up to 5 minutes to start. Other probes wait until it passes                                      |
| `readinessProbe` | `GET /_cluster/health?local=true` on 9200 | Every 10s, 5s time limit  | Traffic goes to the pod only when it answers. `local=true` asks only this node, so the answer is quick |
| `livenessProbe`  | TCP connect to 9200                       | Every 10s                 | Restarts the container if the port stops answering                                                     |

### Storage

| Setting                     | Value                           | Meaning                                                               |
| --------------------------- | ------------------------------- | --------------------------------------------------------------------- |
| `volumeMounts.mountPath`    | `/usr/share/elasticsearch/data` | Where Elasticsearch keeps its data inside the container               |
| `volumeClaimTemplates` name | `elasticsearch-data`            | The disk name. The real claim is `elasticsearch-data-elasticsearch-0` |
| `accessModes`               | `ReadWriteOnce`                 | One node can use the disk at a time                                   |
| `storage`                   | `5Gi`                           | The requested size                                                    |
| (no `storageClassName`)     | -                               | Uses the default class: `hostpath` on Docker Desktop                  |

On **Docker Desktop**, the `hostpath` class stores data inside Docker's own disk, and the
5Gi is only a label. On **AWS EKS**, the default class creates a real EBS disk (the EBS CSI
driver must be installed), and 5Gi is a real limit.

## 5. Run it

Run these from the `k8s-demo-app` folder. The first image download is large (about 1.5 GB).

```bash
kubectl apply -f k8s/logging/01_namespace.yaml
kubectl apply -f k8s/logging/02_elasticsearch.yaml
kubectl rollout status statefulset/elasticsearch -n task-app-logging --timeout=10m
kubectl get pods,pvc,svc -n task-app-logging
```

Expected: `elasticsearch-0` is `1/1 Running`, and the disk is `Bound`.

Open it (keep this running in its own terminal):

```bash
kubectl port-forward svc/elasticsearch 9200 -n task-app-logging
```

## 6. Test it

Health, then save a test document, search it, and delete the test index:

```bash
curl "http://localhost:9200/_cluster/health?pretty"
curl -X POST "http://localhost:9200/test-logs/_doc?refresh=true" -H 'Content-Type: application/json' -d '{"message":"hello from task app"}'
curl "http://localhost:9200/test-logs/_search?q=message:hello&pretty"
curl -X DELETE "http://localhost:9200/test-logs"
```

## 7. Useful commands

All of these need the port-forward from section 5.

| Goal                             | Command                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------- |
| Cluster health                   | `curl "http://localhost:9200/_cluster/health?pretty"`                                 |
| List the log indexes with sizes  | `curl "http://localhost:9200/_cat/indices/task-app-logs-*?v&s=index"`                 |
| See shards (and unassigned ones) | `curl "http://localhost:9200/_cat/shards/task-app-logs-*?v"`                          |
| Memory, CPU of the node          | `curl "http://localhost:9200/_cat/nodes?v&h=name,heap.percent,ram.percent,cpu"`       |
| Disk use                         | `curl "http://localhost:9200/_cat/allocation?v"`                                      |
| Count all logs                   | `curl "http://localhost:9200/task-app-logs-*/_count?pretty"`                          |
| Search for done Sidekiq jobs     | `curl "http://localhost:9200/task-app-logs-*/_search?q=job_event:done&size=2&pretty"` |
| See the field types of an index  | `curl "http://localhost:9200/task-app-logs-2026.12.04/_mapping?pretty"`               |
| Delete one old index (permanent) | `curl -X DELETE "http://localhost:9200/task-app-logs-2026.11.29"`                     |

Each `curl` is a web request. Elasticsearch answers in JSON, and `?pretty` makes it easy to
read. `_cat` commands give tables, and `?v` adds the column names.

## 8. Understanding the health colour

| Colour     | Meaning                                                              |
| ---------- | -------------------------------------------------------------------- |
| **green**  | All primary pieces and all copies are placed                         |
| **yellow** | All data is available, but some **copies (replicas) are not placed** |
| **red**    | Some data is not available                                           |

**Your cluster is yellow, and that is expected.** Each daily log index asks for 1 replica.
A replica must live on a **different** node than its main piece, and there is only one node,
so Elasticsearch leaves the replicas unassigned (6 of them at the time of writing). No data
is lost and searches work. It only means there is no second copy.

Why not green? The template that Logstash installs applies to index names that start with
`ecs-logstash-`. Our index names (`task-app-logs-...`) do not match, so the default of 1
replica applies. To turn replicas off for existing indexes:

```bash
curl -X PUT "http://localhost:9200/task-app-logs-*/_settings" -H 'Content-Type: application/json' -d '{"index":{"number_of_replicas":0}}'
```

New daily indexes would be yellow again unless an index template sets `number_of_replicas`
to 0 for `task-app-logs-*`. This is an idea, and it is **not applied** today.

## 9. How the field types are chosen

Because no template matches our indexes, Elasticsearch **guesses** each field type from the
first value it sees (dynamic mapping). Current results:

| Field                 | Type                        | What it means for you                                            |
| --------------------- | --------------------------- | ---------------------------------------------------------------- |
| `message`             | text, with a `keyword` copy | Word search works on `message`                                   |
| `kubernetes.pod.name` | text, with a `keyword` copy | Use `kubernetes.pod.name.keyword` for exact values and wildcards |
| `request_id`          | text, with a `keyword` copy | Use `request_id.keyword` to match the whole id                   |
| `http_status`         | number (long)               | Use `>` and `<`                                                  |
| `job_seconds`         | number (float)              | Use `>` and `<`                                                  |

A field type **cannot change** inside an existing index. If a field was saved as text, it
stays text in that index. A new day creates a new index, which guesses again.

## 10. Troubleshooting

| Problem                                | Check or fix                                                                           |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| Pod `Pending`                          | `kubectl describe pod elasticsearch-0 -n task-app-logging`. Usually memory or the disk |
| Disk claim `Pending`                   | The storage class does not exist or cannot create disks                                |
| `OOMKilled`                            | Memory over 1536Mi. Raise `limits.memory` (and the heap only up to half of it)         |
| `CrashLoopBackOff`                     | `kubectl logs elasticsearch-0 -n task-app-logging --previous`                          |
| Error about `max virtual memory areas` | The setting `node.store.allow_mmap=false` is missing                                   |
| Health `red`                           | `curl "http://localhost:9200/_cluster/allocation/explain?pretty"` explains why         |
| Searches are slow                      | Check `heap.percent` with `_cat/nodes`. Delete old indexes                             |
| Disk is full                           | At about 85 percent full Elasticsearch stops adding shards. Delete old indexes         |

## 11. Things to know

- Data is stored on the disk, so deleting the **pod** loses nothing. Deleting the **PVC**
  or the **namespace** deletes all stored logs.
- Kibana keeps its own data (saved searches, dashboards, data views) in indexes whose names
  start with `.kibana`. Those are in this same Elasticsearch.
- With security off, any pod can call this API. Never expose port 9200 outside your machine.
- Upgrade rule: change the version in all four tools together.

## 12. Changes planned for later

The project owner plans to make **some changes** later. They are **not done yet**, and this
document describes the setup **as it is today**.

| Change                                    | Status      | Notes                                                                      |
| ----------------------------------------- | ----------- | -------------------------------------------------------------------------- |
| The owner's own changes (to be described) | To be added | The owner will write these here when they are decided                      |
| Convert to **Helm**                       | Planned     | Plain Kubernetes first, then Helm                                          |
| Set replicas to 0 with an index template  | Idea        | Makes the health green on one node                                         |
| Turn on security (password, HTTPS)        | Idea        | Needed outside a local machine. Kibana and Logstash would need a login too |
| Delete old indexes automatically          | Idea        | An index lifecycle policy, for example delete after 7 days                 |
| Use a real storage class on AWS           | Idea        | Add `storageClassName` for EBS when the cluster moves to EKS               |

"Idea" means it was discussed. It is **not** a decision.
