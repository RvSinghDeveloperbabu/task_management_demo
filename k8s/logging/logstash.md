# Logstash

File: `04_logstash.yaml`. Back to the [overview](README.md).

> **Status:** this document describes the setup **as it is today**. The owner will make some
> changes later. See [Changes planned for later](#13-changes-planned-for-later).

## 1. What it is and why we use it

Logstash is a **pipeline** for logs. It receives log lines, changes them, and sends them on.
In this project it sits between Filebeat and Elasticsearch:

```text
Filebeat  ----->  Logstash  ----->  Elasticsearch
                  input
                  filter  (clean, split, drop)
                  output
```

We use it to:

- remove the extra new line at the end of each message,
- split nginx, Rails and Sidekiq lines into **fields** that can be searched and graphed,
- **drop** health check lines, which are noise,
- remove fields we do not need.

Filebeat could send logs to Elasticsearch directly. Logstash gives one central place for
the cleaning rules, so the apps and Filebeat do not change.

## 2. What the file creates

| Object       | Name                | Why                                                                           |
| ------------ | ------------------- | ----------------------------------------------------------------------------- |
| `ConfigMap`  | `logstash-pipeline` | Holds the pipeline file `logstash.conf`, so you can change it without a build |
| `Deployment` | `logstash`          | Runs the pod                                                                  |
| `Service`    | `logstash`          | The name `logstash:5044`, which Filebeat uses                                 |

**Why a Deployment?** In this setup Logstash keeps no data on disk. Events wait in memory
only for a short time.

## 3. Words you will see

| Word        | Simple meaning                                                             |
| ----------- | -------------------------------------------------------------------------- |
| Event       | One log line with all its fields, as it moves through the pipeline         |
| Field       | One value of an event, such as `message`                                   |
| `[a][b]`    | A field inside a field. `[kubernetes][pod][name]` is `kubernetes.pod.name` |
| `%{field}`  | Insert the value of a field into a text                                    |
| Plugin      | A building block: `beats`, `mutate`, `grok`, `drop`, `elasticsearch`       |
| Grok        | A tool that matches text against a pattern and pulls out named parts       |
| Conditional | An `if` that runs rules only for some events                               |

## 4. The pipeline, step by step

This is the text inside the ConfigMap (`logstash.conf`). It has three blocks, and events
always move through them in this order: `input`, `filter`, `output`.

### 4.1 Input

```text
input {
  beats {
    port => 5044
  }
  # Test input: lets us send one log with curl. we remove it later.
  http {
    port => 8080
  }
}
```

| Part               | Meaning                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `beats`, port 5044 | Listens for Filebeat. This is the real input                                                               |
| `http`, port 8080  | A **test door**: you can send one JSON log with `curl`. It is still in the file and is planned for removal |

### 4.2 Filter: clean up

```text
mutate {
  strip => ["message"]
}

mutate {
  remove_field => ["[agent]", "[kubernetes][node][labels]", "[kubernetes][namespace_labels]"]
}
```

| Rule                                         | Why                                                                                                   |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `strip` on `message`                         | Filebeat leaves a new line at the end of every message. This removes spaces and new lines at the ends |
| `remove_field` for `agent`                   | Filebeat details that repeat on every line                                                            |
| `remove_field` for node and namespace labels | Long lists of labels that repeat on every line. Removing them saves disk space                        |

### 4.3 Filter: nginx (web server) logs

```text
if [kubernetes][pod][name] =~ /^task-app-web/ {
  grok {
    match => { "message" => '^%{IPORHOST:client_ip} - %{DATA:remote_user} \[%{HTTPDATE}\] "%{WORD:http_method} %{NOTSPACE:url_path} HTTP/%{NUMBER}" %{INT:http_status:int} %{INT:response_bytes:int} "%{DATA:referrer}" "%{DATA:user_agent_text}" "%{DATA:forwarded_for}"$' }
    tag_on_failure => []
  }
  # Drop the Kubernetes health checks
  if [user_agent_text] =~ /^kube-probe/ {
    drop { }
  }
}
```

**The condition.** `=~ /^task-app-web/` means "the pod name starts with `task-app-web`". The
rules run only for the web pods. `^` means "at the start".

**The line it reads:**

```text
10.1.1.44 - test [04/Dec/2026:11:21:51 +0000] "GET /api/tasks?page=1 HTTP/1.1" 304 0 "http://localhost/" "Mozilla/5.0 ..." "192.168.65.1"
```

**The pattern, piece by piece:**

| Piece of the pattern        | Matches                        | Stored as                      |
| --------------------------- | ------------------------------ | ------------------------------ |
| `^`                         | The start of the text          | -                              |
| `%{IPORHOST:client_ip}`     | `10.1.1.44`                    | `client_ip`                    |
| ` - `                       | A dash and spaces              | -                              |
| `%{DATA:remote_user}`       | `test` (or `-` if no login)    | `remote_user`                  |
| `\[%{HTTPDATE}\]`           | `[04/Dec/2026:11:21:51 +0000]` | not stored (no name)           |
| `"%{WORD:http_method}`      | `GET`                          | `http_method`                  |
| `%{NOTSPACE:url_path}`      | `/api/tasks?page=1`            | `url_path`                     |
| `HTTP/%{NUMBER}"`           | `HTTP/1.1"`                    | not stored                     |
| `%{INT:http_status:int}`    | `304`                          | `http_status`, as a **number** |
| `%{INT:response_bytes:int}` | `0`                            | `response_bytes`, as a number  |
| `"%{DATA:referrer}"`        | `"http://localhost/"`          | `referrer`                     |
| `"%{DATA:user_agent_text}"` | `"Mozilla/5.0 ..."`            | `user_agent_text`              |
| `"%{DATA:forwarded_for}"`   | `"192.168.65.1"`               | `forwarded_for`                |
| `$`                         | The end of the text            | -                              |

**How to read a pattern:**

- `%{PATTERN:name}` means "match this kind of text and save it as `name`".
- `%{PATTERN:name:int}` also changes the saved text into a number.
- `\[` and `\]` are real square brackets. A backslash removes the special meaning.
- The text is in **single quotes** because it contains double quotes.
- A name left out (like `%{HTTPDATE}`) means "match it, but do not save it".

**Grok patterns used in this file:**

| Pattern             | Matches                                           |
| ------------------- | ------------------------------------------------- |
| `IPORHOST`          | An IP address or a host name                      |
| `DATA`              | Any text, as short as possible                    |
| `GREEDYDATA`        | Any text, as long as possible                     |
| `HTTPDATE`          | A date like `04/Dec/2026:11:21:51 +0000`          |
| `WORD`              | One word (letters, numbers, underscore)           |
| `NOTSPACE`          | Anything up to the next space                     |
| `NUMBER`            | A number, such as `1.1` or `35.013`               |
| `INT`               | A whole number                                    |
| `UUID`              | An id like `e726bbc2-da40-4fae-a972-d00db94645d9` |
| `TIMESTAMP_ISO8601` | A date like `2026-12-04T11:21:42.743Z`            |
| `LOGLEVEL`          | `INFO`, `WARN`, `ERROR` and so on                 |

**`tag_on_failure => []`.** If a line does not match, Grok normally adds the tag
`_grokparsefailure`. An empty list turns that off. The line is still kept, with only the
Filebeat fields.

**The health check drop.** Kubernetes asks nginx for `/` every few seconds, using a browser
name that starts with `kube-probe`. `drop { }` throws such events away, so they never reach
Elasticsearch.

### 4.4 Filter: Rails API logs

```text
if [kubernetes][pod][name] =~ /^rails-api-app/ {
  grok {
    match => { "message" => '^\[%{UUID:request_id}\] %{GREEDYDATA:rails_message}$' }
    tag_on_failure => []
  }
  # Drop the Kubernetes health checks
  if [rails_message] =~ /^Started GET "\/(health|ready)"/ or [rails_message] =~ /^Processing by HealthController#/ {
    drop { }
  }
}
```

**The line it reads:**

```text
[e726bbc2-da40-4fae-a972-d00db94645d9] Started GET "/health" for 10.1.0.1 at 2026-12-04 11:21:59 +0000
```

| Part                                 | Meaning                                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `\[%{UUID:request_id}\]`             | The id in square brackets becomes `request_id`. All lines of one request share it                 |
| `%{GREEDYDATA:rails_message}`        | The rest of the line becomes `rails_message`                                                      |
| `/^Started GET "\/(health\|ready)"/` | Lines that start with `Started GET "/health"` or `"/ready"` (`\/` is a slash, the bar means "or") |
| `/^Processing by HealthController#/` | The line that names the health controller                                                         |

**A limit.** For each health check, Rails prints three lines: `Started`, `Processing` and
`Completed 200 OK in 1ms`. The first two are dropped. The `Completed` line has **no path**,
so Logstash cannot tell that it belongs to a health check, and it stays. To remove it too,
the Rails app itself must stop logging health checks.

### 4.5 Filter: Sidekiq logs

```text
if [kubernetes][pod][name] =~ /^rails-sidekiq-app/ {
  grok {
    match => { "message" => '^%{TIMESTAMP_ISO8601} pid=%{INT} tid=%{NOTSPACE} class=%{NOTSPACE:job_class} jid=%{NOTSPACE:job_id}(?: elapsed=%{NUMBER:job_seconds:float})? %{LOGLEVEL:log_level}: %{GREEDYDATA:job_event}$' }
    tag_on_failure => []
  }
}
```

**The lines it reads:**

```text
2026-12-04T11:21:42.743Z pid=1 tid=74p class=TaskProcessorJob jid=dfd6d99ee7a8f685d885664a INFO: start
2026-12-04T11:21:42.741Z pid=1 tid=74p class=TaskProcessorJob jid=c07c34ad2722dd8df08f7c13 elapsed=35.013 INFO: done
```

| Piece of the pattern                        | Matches                    | Stored as                          |
| ------------------------------------------- | -------------------------- | ---------------------------------- |
| `%{TIMESTAMP_ISO8601}`                      | `2026-12-04T11:21:42.743Z` | not stored (Filebeat has the time) |
| `pid=%{INT} tid=%{NOTSPACE}`                | `pid=1 tid=74p`            | not stored                         |
| `class=%{NOTSPACE:job_class}`               | `TaskProcessorJob`         | `job_class`                        |
| `jid=%{NOTSPACE:job_id}`                    | `c07c34ad...`              | `job_id`                           |
| `(?: elapsed=%{NUMBER:job_seconds:float})?` | `elapsed=35.013`           | `job_seconds`, as a decimal number |
| `%{LOGLEVEL:log_level}:`                    | `INFO:`                    | `log_level`                        |
| `%{GREEDYDATA:job_event}`                   | `start` or `done`          | `job_event`                        |

The part `(?: ... )?` is **optional**. The `start` line has no `elapsed`, and the `done`
line has it. The `?` at the end means "zero or one time".

### 4.6 Output

```text
output {
  elasticsearch {
    hosts => ["http://elasticsearch:9200"]
    index => "task-app-logs-%{+YYYY.MM.dd}"
  }
}
```

| Part    | Meaning                                                                                  |
| ------- | ---------------------------------------------------------------------------------------- |
| `hosts` | Where Elasticsearch is (the Service name)                                                |
| `index` | The index name. `%{+YYYY.MM.dd}` is the date of the **event** (its `@timestamp`), in UTC |

Because the date comes from the event, old lines went into old daily indexes. Logstash's
messages say "Not eligible for data streams". That is normal, because we chose our own index
name.

## 5. The Deployment, line by line

| Setting               | Value                             | Meaning                                                                                                                          |
| --------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `image`               | `logstash:8.19.7`                 | Same version as the other tools                                                                                                  |
| `securityContext`     | `runAsUser: 1000`, `runAsNonRoot` | Runs as the `logstash` user, never as root                                                                                       |
| Port `5044` (`beats`) | -                                 | Filebeat connects here                                                                                                           |
| Port `8080` (`http`)  | -                                 | The test input                                                                                                                   |
| Port `9600` (`api`)   | -                                 | Logstash's own status API                                                                                                        |
| `LS_JAVA_OPTS`        | `-Xms512m -Xmx512m`               | Java memory (heap) of 512 MB                                                                                                     |
| `PIPELINE_WORKERS`    | `"2"`                             | Becomes `pipeline.workers`. Two threads do the filter work. The default is one for each CPU core (6 here), which uses more CPU   |
| `requests`            | `200m` CPU, `768Mi` memory        | Reserved                                                                                                                         |
| `limits`              | `1` CPU, `1Gi` memory             | Maximum. Java needs memory **outside** the 512 MB heap too, so 1Gi is not much room                                              |
| `startupProbe`        | TCP 5044, every 10s, 30 times     | Up to 5 minutes to start                                                                                                         |
| `readinessProbe`      | TCP 5044, every 10s               | Ready only when Filebeat can connect. The status API (9600) starts **earlier** than the pipeline, so it would say ready too soon |
| `livenessProbe`       | `GET /` on 9600, every 10s        | Restarts Logstash if the status API stops answering                                                                              |
| `volumeMounts`        | `/usr/share/logstash/pipeline`    | The ConfigMap appears as a folder. Logstash reads every file there. This **replaces** the default folder                         |
| `volumes`             | ConfigMap `logstash-pipeline`     | The source of that folder                                                                                                        |

The Service has two ports: `5044` (Filebeat) and `8080` (the test input).

At the time of writing, Logstash used about 720 MiB of its 1Gi limit. If it is killed
(`OOMKilled`), raise `limits.memory`.

## 6. Run it

Run these from the `k8s-demo-app` folder. Elasticsearch should already be running. The image
is large (about 1.5 GB).

```bash
kubectl apply -f k8s/logging/04_logstash.yaml
kubectl rollout status deployment/logstash -n task-app-logging --timeout=10m
kubectl logs deployment/logstash -n task-app-logging --tail=15
```

Look for `Pipeline started`, `Starting server on port: 5044` and `Pipelines running`.

## 7. Change the pipeline

The pipeline is in a ConfigMap, and **Logstash does not reload it by itself**.

```bash
kubectl apply -f k8s/logging/04_logstash.yaml
kubectl rollout restart deployment/logstash -n task-app-logging
kubectl rollout status deployment/logstash -n task-app-logging --timeout=10m
```

This is safe. The new pod must be ready before the old pod stops. If the new pod crashes
(for example because of a typing mistake in the pipeline), the old pod keeps running. Read
the error with `kubectl logs <new-pod> -n task-app-logging`.

A change affects **only new logs**. Lines already saved stay as they were.

## 8. Test the pipeline

### 8.1 With the test door (while it exists)

Keep this running in its own terminal. It uses port 8081 on your Mac:

```bash
kubectl port-forward svc/logstash 8081:8080 -n task-app-logging
```

Send one log. The answer is `ok`:

```bash
curl -X POST http://localhost:8081 -H 'Content-Type: application/json' -d '{"message":"hello from logstash test"}'
```

Find it (needs the Elasticsearch port-forward):

```bash
curl "http://localhost:9200/task-app-logs-*/_search?q=message:hello&pretty"
```

This proves the path from `curl` to Elasticsearch. It does not test Filebeat.

### 8.2 Test the filter rules before you apply them

This runs Logstash once in a temporary container, with real sample lines, and **does not
touch Elasticsearch**. It is limited to 1 GB of memory and 2 CPUs, and takes about a minute.

1. Create a folder, for example `ls-test`, with two files.
2. `test.conf` has the same `filter { ... }` block as the ConfigMap, with a new input and
   output around it:

```text
input { stdin { codec => json_lines } }

filter {
  ... the same filter block as in the ConfigMap ...
}

output { stdout { codec => json_lines } }
```

3. `input.jsonl` has one JSON event per line. The pod name decides which rules run:

```text
{"message":"[e726bbc2-da40-4fae-a972-d00db94645d9] Started GET \"/health\" for 10.1.0.1 at 2026-12-04 11:21:59 +0000\n","kubernetes":{"pod":{"name":"rails-api-app-test"}}}
{"message":"2026-12-04T11:21:42.741Z pid=1 tid=74p class=TaskProcessorJob jid=c07c34ad2722dd8df08f7c13 elapsed=35.013 INFO: done\n","kubernetes":{"pod":{"name":"rails-sidekiq-app-test"}}}
```

4. Run it:

```bash
docker run --rm -i --memory 1g --cpus 2 -e LS_JAVA_OPTS="-Xms256m -Xmx384m" -e PIPELINE_WORKERS=1 \
  -v "$PWD/ls-test:/test:ro" docker.elastic.co/logstash/logstash:8.19.7 -f /test/test.conf < ls-test/input.jsonl
```

The output lines are JSON events. The health check line is missing (dropped), and the Sidekiq
line shows `job_class`, `job_id`, `job_seconds` and `job_event`. Delete the `ls-test` folder
afterwards.

## 9. Look inside a running Logstash

The status API shows how many events came in and went out. When rules drop events, `out` is
smaller than `in`.

```bash
kubectl exec -n task-app-logging deploy/logstash -- curl -s "localhost:9600/_node/stats/events?pretty"
```

Other useful views:

```bash
kubectl exec -n task-app-logging deploy/logstash -- curl -s "localhost:9600/_node/stats/pipelines?pretty"
kubectl top pod -n task-app-logging
```

## 10. Remove the test input (when you are ready)

The `http` input is only for testing. To remove it later:

1. Delete the whole `http { ... }` block and its comment from the `input` block.
2. Delete the `http` port `8080` from the container `ports` and from the Service.
3. Apply, then restart Logstash (section 7).

After that, only Filebeat can send logs. Nothing else changes.

## 11. Troubleshooting

| Problem                                    | Check or fix                                                                                               |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Pod stays `ContainerCreating`              | The image is still downloading                                                                             |
| `CrashLoopBackOff` after a pipeline change | A mistake in the pipeline. `kubectl logs <pod> -n task-app-logging --previous`. Look for `Expected one of` |
| Fields are missing on new lines            | The Grok pattern did not match. Compare it with a real line. Test it as in section 8.2                     |
| Fields still missing in Kibana             | Refresh the fields of the data view                                                                        |
| Messages still show a new line at the end  | The old pipeline is still running. Restart Logstash                                                        |
| "Connection refused" to Elasticsearch      | Elasticsearch is down. Logstash retries and keeps the events for a while                                   |
| No new logs, Filebeat shows errors         | Logstash is not ready or port 5044 is wrong. See [filebeat.md](filebeat.md)                                |
| `OOMKilled`                                | Memory over 1Gi. Raise `limits.memory`                                                                     |
| Health lines still appear                  | The `Completed 200 OK` lines remain (section 4.4). Other health lines mean a pattern no longer matches     |

## 12. Things to know

- Events wait in a **memory** queue. If Logstash stops suddenly, events that are inside it
  can be lost. A persistent queue (on a disk) would protect them. It is not turned on.
- If Elasticsearch is down, Logstash waits and retries, and Filebeat slows down.
- The pipeline decides by **pod name**. If you rename a Deployment, update the conditions.
- Single quotes around a pattern, double quotes inside it. Keep that style.

## 13. Changes planned for later

The project owner plans to make **some changes** later. They are **not done yet**, and this
document describes the setup **as it is today**.

| Change                                     | Status      | Notes                                                  |
| ------------------------------------------ | ----------- | ------------------------------------------------------ |
| The owner's own changes (to be described)  | To be added | The owner will write these here when they are decided  |
| Convert to **Helm**                        | Planned     | Plain Kubernetes first, then Helm                      |
| Remove the `http` test input and port 8080 | Idea        | See section 10                                         |
| Parse Redis and Postgres lines             | Idea        | Add two more `if` blocks with their own Grok patterns  |
| Stop Rails health logs in the app          | Idea        | Removes the last `Completed 200 OK` lines              |
| Turn on a persistent queue                 | Idea        | Protects events if Logstash stops suddenly             |
| Use a password for Elasticsearch           | Idea        | Add `user` and `password` in the output, from a Secret |

"Idea" means it was discussed. It is **not** a decision.
