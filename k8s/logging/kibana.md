# Kibana

File: `03_kibana.yaml`. Back to the [overview](README.md).

> **Status:** this document describes the setup **as it is today**. The owner will make some
> changes later. See [Changes planned for later](#11-changes-planned-for-later).

## 1. What it is and why we use it

Kibana is the **web page** for Elasticsearch. You use it to:

- search the logs and read them (Discover),
- draw graphs and dashboards from the log fields,
- run direct commands against Elasticsearch (Dev Tools).

Kibana keeps **no logs of its own**. When you open a page, it asks Elasticsearch for the
data. Its own saved items (data views, saved searches, dashboards) are stored in
Elasticsearch, in indexes whose names start with `.kibana`.

## 2. What the file creates

| Object       | Name     | Why                                                                          |
| ------------ | -------- | ---------------------------------------------------------------------------- |
| `Deployment` | `kibana` | Runs one Kibana pod and replaces it if it fails                              |
| `Service`    | `kibana` | A fixed name and address (`kibana:5601`) for the pod, used by `port-forward` |

**Why a Deployment?** Kibana stores nothing on its own disk, so any new pod works the same
as the old one. It does not need a StatefulSet or a disk.

**Why a normal Service and not an Ingress?** We open Kibana only through
`kubectl port-forward`, so it can be reached from your own machine only.

## 3. The configuration, line by line

### Deployment

| Setting    | Value                 | Meaning                                         |
| ---------- | --------------------- | ----------------------------------------------- |
| `replicas` | `1`                   | One Kibana pod                                  |
| `image`    | `kibana:8.19.7`       | Must have the **same version** as Elasticsearch |
| `ports`    | `5601` (named `http`) | The web port of Kibana                          |

### Environment settings

| Variable              | Value                       | Why                                                                                                         |
| --------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ELASTICSEARCH_HOSTS` | `http://elasticsearch:9200` | Where Elasticsearch is. The name comes from the headless Service. It uses `http` because security is off    |
| `NODE_OPTIONS`        | `--max-old-space-size=512`  | Kibana runs on Node.js. This limits its working memory to 512 MB, so it stays under the 1Gi container limit |

### Resources

| Setting           | Value   | Meaning                                    |
| ----------------- | ------- | ------------------------------------------ |
| `requests.cpu`    | `200m`  | A fifth of a CPU core is reserved          |
| `requests.memory` | `512Mi` | 512 MiB is reserved                        |
| `limits.cpu`      | `1`     | At most one core                           |
| `limits.memory`   | `1Gi`   | Over this, the pod is killed (`OOMKilled`) |

At the time of writing, Kibana used about 600 MiB.

### Health checks (probes)

| Probe            | Check                     | Timing                    | Why                                                                          |
| ---------------- | ------------------------- | ------------------------- | ---------------------------------------------------------------------------- |
| `startupProbe`   | TCP connect to 5601       | Every 10s, up to 30 times | Kibana takes 1 to 2 minutes to start. This allows up to 5 minutes            |
| `readinessProbe` | `GET /api/status` on 5601 | Every 10s, 5s time limit  | The answer is an error until Kibana is ready, so no traffic goes to it early |
| `livenessProbe`  | TCP connect to 5601       | Every 10s                 | Restarts the container if the port stops answering                           |

### Service

| Setting      | Value         | Meaning                              |
| ------------ | ------------- | ------------------------------------ |
| `selector`   | `app: kibana` | Send traffic to pods with this label |
| `port`       | `5601`        | The port of the Service              |
| `targetPort` | `5601`        | The port inside the pod              |

### What is not in the file

| Not set           | What it means                                                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `securityContext` | The file does not choose a user, so the container uses the default user of the image (not root). You may add `runAsUser: 1000` and `runAsNonRoot: true`, as Elasticsearch has                    |
| Encryption keys   | Kibana prints a warning that no encryption key is set. They matter for features such as alerting and for keeping sessions after a restart. We use neither, so the warning is safe to ignore here |
| Login             | Security is off in Elasticsearch, so Kibana has no login page                                                                                                                                    |

## 4. Run it

Run these from the `k8s-demo-app` folder. Elasticsearch must already be running.

```bash
kubectl apply -f k8s/logging/03_kibana.yaml
kubectl rollout status deployment/kibana -n task-app-logging --timeout=10m
kubectl get pods -n task-app-logging
```

The first start needs the image download and 1 to 2 minutes of start time. Then open it
(keep this running in its own terminal):

```bash
kubectl port-forward svc/kibana 5601 -n task-app-logging
```

Open <http://localhost:5601>. If you see "Kibana server is not ready yet", wait a minute and
reload. If a welcome page appears, choose to explore on your own.

### Without port-forward (Ingress)

You can open Kibana at <http://kibana.localhost> with no `port-forward`. This needs an
**optional** Ingress file, `07_kibana_ingress.yaml`, which is **not created yet**. The full
file and the steps are in section 8 of the [overview](README.md). In short:

```bash
kubectl apply -f k8s/logging/07_kibana_ingress.yaml
```

The Ingress must be in the same namespace as the Service (`task-app-logging`). It uses the
ingress-nginx controller that already runs in your cluster.

## 5. First check: Dev Tools

1. Open the menu (top left) and choose **Management, Dev Tools**.
2. In the left box type `GET _cluster/health` and click the **play** button.
3. The right side shows the health. This proves Kibana can reach Elasticsearch.

## 6. Make a data view (one time)

A **data view** tells Kibana which indexes to read. Without it, Discover has nothing to show.

1. Open the menu and choose **Management, Stack Management**.
2. Choose **Data Views**, then **Create data view**.
3. Set **Name** and **Index pattern** to `task-app-logs-*`. The star means "all days".
4. Set **Timestamp field** to `@timestamp`.
5. Click **Save data view to Kibana**.

The data view is saved in Elasticsearch, so it stays after Kibana restarts.

**After a Logstash change adds new fields**, open the data view and click the **refresh
fields** button. Otherwise the new fields do not appear in the field list.

## 7. Use Discover

1. Open the menu and choose **Analytics, Discover**.
2. Choose the data view `task-app-logs-*`.
3. Set the time range at the top right (for example **Last 15 minutes**).
4. Type a search in the bar and press Enter.
5. Click a field in the left list and choose **Add** to show it as a column.
6. Click the arrow at the start of a row to see every field of that line.

The bar bottom of the screen shows how many lines match. If you see nothing, the time range
is usually the reason.

### The search language (KQL)

| Goal                             | Search                                                        |
| -------------------------------- | ------------------------------------------------------------- |
| One pod type                     | `kubernetes.pod.name.keyword : rails-sidekiq*`                |
| Finished jobs                    | `job_event : "done"`                                          |
| Slow jobs                        | `job_seconds > 30`                                            |
| Failed web requests              | `http_status >= 400`                                          |
| Requests to one path             | `url_path.keyword : /api/tasks*`                              |
| One Rails request, all its lines | `request_id.keyword : "e726bbc2-da40-4fae-a972-d00db94645d9"` |
| Words in the text                | `message : "Completed 200"`                                   |
| Combine                          | `job_event : "done" and job_seconds > 30`                     |
| Leave something out              | `not kubernetes.pod.name.keyword : task-app-web*`             |
| Lines that have a field          | `job_id : *`                                                  |

Rules:

- `field : value` finds a match. `and`, `or` and `not` combine searches.
- `*` is a wildcard. Use it with the `.keyword` form of a name.
- Use `>`, `>=`, `<` and `<=` only with number fields (`http_status`, `job_seconds`).
- Put words with spaces in quotes.
- **Use `.keyword` for exact values and wildcards** on `kubernetes.pod.name`, `url_path` and
  `request_id`. The plain field is split into words and often gives surprising results.

## 8. Make a graph (Lens)

Example: average time of Sidekiq jobs.

1. Open the menu and choose **Analytics, Dashboards, Create dashboard, Create visualization**.
2. Choose the data view `task-app-logs-*`.
3. In the search bar, type `job_event : "done"`.
4. Drag `job_seconds` to the centre. Change the function to **Average**.
5. The horizontal axis is time. Choose a bar or line chart.
6. Click **Save and return**, then save the dashboard.

More ideas:

| Graph                       | How                                                                |
| --------------------------- | ------------------------------------------------------------------ |
| Web requests by status code | Search `http_status : *`. Count of records, split by `http_status` |
| Busiest pods                | Count of records, split by `kubernetes.pod.name.keyword`           |
| Jobs finished over time     | Search `job_event : "done"`. Count of records over time            |
| Slowest jobs                | Table of `job_id`, `job_seconds`, sorted by `job_seconds`          |

## 9. Troubleshooting

| Problem                                  | Check or fix                                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------- |
| Pod stays `ContainerCreating`            | The image is still downloading. `kubectl describe pod -l app=kibana -n task-app-logging` |
| "Kibana server is not ready yet"         | Elasticsearch is down or still starting. `kubectl get pods -n task-app-logging`          |
| Pod never becomes ready                  | `kubectl logs deployment/kibana -n task-app-logging --tail=50`                           |
| `OOMKilled`                              | Over 1Gi. Raise `limits.memory`, and keep `--max-old-space-size` below it                |
| Discover shows "No results"              | Widen the time range, remove the search, and check that logs are arriving                |
| Discover asks to create a data view      | Follow section 6                                                                         |
| A new field is missing                   | Refresh the fields of the data view                                                      |
| A search on a name gives strange results | Use the `.keyword` form                                                                  |
| Port 5601 does not answer                | The `port-forward` command stopped. Start it again                                       |
| `kibana.localhost` does not open         | Check `kubectl get ingress -n task-app-logging`, and that the Ingress file was applied   |

## 10. Things to know

- Deleting the Kibana **pod** loses nothing. Your saved items are in Elasticsearch.
- Deleting Elasticsearch data (the disk) also deletes your data views and dashboards.
- Kibana and Elasticsearch must have the **same version**.
- There is no login. Use it only through `port-forward`, on your own machine.

## 11. Changes planned for later

The project owner plans to make **some changes** later. They are **not done yet**, and this
document describes the setup **as it is today**.

| Change                                    | Status      | Notes                                                               |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------- |
| The owner's own changes (to be described) | To be added | The owner will write these here when they are decided               |
| Convert to **Helm**                       | Planned     | Plain Kubernetes first, then Helm                                   |
| Add `securityContext` to the Deployment   | Idea        | `runAsUser: 1000`, `runAsNonRoot: true`                             |
| Turn on login                             | Idea        | Needs Elasticsearch security first, then a Kibana user and password |
| Set Kibana encryption keys                | Idea        | Only needed for alerting and to keep sessions                       |
| Save a ready-made dashboard               | Idea        | Export it from Kibana and keep the file in this folder              |
| Open Kibana with an Ingress               | Planned     | Optional file `07_kibana_ingress.yaml`, see the overview, section 8 |

"Idea" means it was discussed. It is **not** a decision.
