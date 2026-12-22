import { useCallback, useEffect, useRef, useState } from "react";
import { createTask, deleteTask, fetchInfo, fetchTasks } from "./api.js";
import LoadTestPanel from "./LoadTestPanel.jsx";
import ToolLinks from "./ToolLinks.jsx";

const POLL_MS = 2000;
const STATUSES = ["pending", "processing", "done"];
const DEFAULT_SLEEP_SECONDS = "5";
const MAX_SLEEP_SECONDS = 3600;
const EMPTY_META = { page: 1, total: 0, total_pages: 1 };

export default function App() {
  const [tasks, setTasks] = useState([]);
  const [meta, setMeta] = useState(EMPTY_META);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [info, setInfo] = useState(null);
  const [title, setTitle] = useState("");
  const [sleepSeconds, setSleepSeconds] = useState(DEFAULT_SLEEP_SECONDS);
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const latestRequest = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++latestRequest.current;
    try {
      const [taskPage, serverInfo] = await Promise.all([
        fetchTasks({ page, status, query: query.trim() }),
        fetchInfo(),
      ]);
      // Ignore a slow response for an old page or filter.
      if (requestId !== latestRequest.current) return;

      setTasks(taskPage.tasks);
      setMeta(taskPage.meta);
      // The server moves us back if the page no longer exists (e.g. after a delete).
      if (taskPage.meta.page !== page) setPage(taskPage.meta.page);
      setInfo(serverInfo);
      setError(null);
    } catch (e) {
      if (requestId === latestRequest.current) setError(e.message);
    }
  }, [page, status, query]);

  // Poll so you can watch pending -> processing -> done as Sidekiq works.
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const sleepValue = Number(sleepSeconds);
  const sleepValid =
    sleepSeconds !== "" &&
    Number.isInteger(sleepValue) &&
    sleepValue >= 0 &&
    sleepValue <= MAX_SLEEP_SECONDS;

  async function handleSubmit(event) {
    event.preventDefault();
    if (!title.trim() || !sleepValid) return;

    setSubmitting(true);
    try {
      await createTask(title.trim(), sleepValue);
      setTitle("");
      // New tasks are listed first, so go to page 1 to show it.
      if (page === 1) await refresh();
      else setPage(1);
    } catch (e) {
      setError(e.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(id) {
    try {
      await deleteTask(id);
      await refresh();
    } catch (e) {
      setError(e.message);
    }
  }

  function handleStatusChange(event) {
    setStatus(event.target.value);
    setPage(1);
  }

  function handleQueryChange(event) {
    setQuery(event.target.value);
    setPage(1);
  }

  const filtering = status !== "" || query.trim() !== "";

  return (
    <main className="container">
      <h1>Task Queue Demo</h1>
      <p className="subtitle">React → Rails API → Sidekiq → Postgres / Redis</p>

      <ToolLinks />

      <section className="info">
        <div>
          <span className="label">API pod</span>
          <code>{info?.pod ?? "…"}</code>
        </div>
        <div>
          <span className="label">Sidekiq workers</span>
          <code>{info?.sidekiq?.processes ?? "?"}</code>
        </div>
        <div>
          <span className="label">Queued</span>
          <code>{info?.sidekiq?.enqueued ?? "?"}</code>
        </div>
        <div>
          <span className="label">Processed</span>
          <code>{info?.sidekiq?.processed ?? "?"}</code>
        </div>
      </section>

      <LoadTestPanel />

      <form onSubmit={handleSubmit} className="form">
        <input
          className="title-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="New task title"
          maxLength={200}
          aria-label="Task title"
        />
        <label className="sleep-field">
          <span className="label">Sleep (seconds)</span>
          <input
            type="number"
            min={0}
            max={MAX_SLEEP_SECONDS}
            step={1}
            value={sleepSeconds}
            onChange={(e) => setSleepSeconds(e.target.value)}
          />
        </label>
        <button type="submit" disabled={submitting || !title.trim() || !sleepValid}>
          {submitting ? "Adding…" : "Add task"}
        </button>
      </form>

      <div className="filters">
        <input
          type="search"
          value={query}
          onChange={handleQueryChange}
          placeholder="Search by title"
          aria-label="Search tasks by title"
        />
        <select value={status} onChange={handleStatusChange} aria-label="Filter by status">
          <option value="">All statuses</option>
          {STATUSES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>

      {error && <p className="error">⚠ {error}</p>}

      <ul className="tasks">
        {tasks.map((task) => (
          <li key={task.id}>
            <div className="task-main">
              <strong>{task.title}</strong>
              <small>Sleep: {task.sleep_seconds}s</small>
              {task.result && <small>{task.result}</small>}
            </div>
            <span className={`badge ${task.status}`}>{task.status}</span>
            <button className="delete" onClick={() => handleDelete(task.id)} aria-label="Delete task">
              ✕
            </button>
          </li>
        ))}
        {tasks.length === 0 && !error && (
          <li className="empty">
            {filtering ? "No tasks match these filters." : "No tasks yet — add one above."}
          </li>
        )}
      </ul>

      <nav className="pagination" aria-label="Task pages">
        <button type="button" onClick={() => setPage(page - 1)} disabled={page <= 1}>
          Previous
        </button>
        <span>
          Page {meta.page} of {meta.total_pages} ({meta.total} tasks)
        </span>
        <button type="button" onClick={() => setPage(page + 1)} disabled={page >= meta.total_pages}>
          Next
        </button>
      </nav>
    </main>
  );
}
