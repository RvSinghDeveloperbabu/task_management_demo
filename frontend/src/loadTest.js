import { createTask } from "./api.js";

// Each scenario describes ONE kind of load. The runner below repeats it with
// several "workers" (parallel loops) until time runs out, the request limit is
// reached, or the user clicks Stop.
export const SCENARIOS = {
  frontend: {
    title: "Load the frontend",
    help: "Downloads the page again and again from nginx (static files, no Rails).",
    workers: 20,
    durationMs: 60_000,
    maxRequests: Infinity,
    // A different query string each time, so the browser cannot reuse a cached copy.
    request: async (n) => {
      const response = await fetch(`/?load=${n}`, { cache: "no-store" });
      await response.arrayBuffer();
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    },
  },

  rails: {
    title: "Load the Rails API",
    help: "Asks for 100 tasks with a text search (database + JSON work) and /api/info (Redis).",
    workers: 20,
    durationMs: 60_000,
    maxRequests: Infinity,
    request: async (n) => {
      const letter = "abcdefghijklmnopqrstuvwxyz"[n % 26];
      const path = n % 4 === 0 ? "/api/info" : `/api/tasks?per_page=100&q=${letter}`;
      const response = await fetch(path, { cache: "no-store" });
      await response.arrayBuffer();
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    },
  },

  worker: {
    title: "Load the Sidekiq worker",
    help: "Adds 200 tasks that each sleep 10 seconds. The queue grows past 100, so KEDA should add worker pods.",
    workers: 10,
    durationMs: 120_000,
    maxRequests: 200,
    // Titles start with "load-test" so you can find them with the search box.
    request: (n) => createTask(`load-test-${Date.now()}-${n}`, 10),
  },
};

// Starts a test. Returns { stop, snapshot }.
//   snapshot() -> { sent, ok, failed, elapsedMs, running }
export function startLoad(scenario) {
  const startedAt = performance.now();
  const stats = { sent: 0, ok: 0, failed: 0 };
  let running = true;
  let finishedAt = null;
  let active = scenario.workers;

  const finish = () => {
    running = false;
    finishedAt ??= performance.now();
  };

  async function workerLoop() {
    while (
      running &&
      performance.now() - startedAt < scenario.durationMs &&
      stats.sent < scenario.maxRequests
    ) {
      const n = stats.sent++; // taken before the await, so each request gets its own number
      try {
        await scenario.request(n);
        stats.ok++;
      } catch {
        stats.failed++;
      }
    }
    if (--active === 0) finish();
  }

  for (let i = 0; i < scenario.workers; i++) workerLoop();

  return {
    stop: finish,
    snapshot: () => ({
      ...stats,
      elapsedMs: (finishedAt ?? performance.now()) - startedAt,
      running,
    }),
  };
}
