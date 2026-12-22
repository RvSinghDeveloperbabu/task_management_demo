import { useEffect, useRef, useState } from "react";
import { SCENARIOS, startLoad } from "./loadTest.js";

const IDLE = { sent: 0, ok: 0, failed: 0, elapsedMs: 0, running: false };

function LoadCard({ name, scenario }) {
  const runRef = useRef(null);
  const [stats, setStats] = useState(IDLE);

  // Refresh the numbers twice a second while a test is running.
  useEffect(() => {
    if (!stats.running) return undefined;
    const timer = setInterval(() => {
      if (runRef.current) setStats(runRef.current.snapshot());
    }, 500);
    return () => clearInterval(timer);
  }, [stats.running]);

  // Stop the test if this page part is removed.
  useEffect(() => () => runRef.current?.stop(), []);

  function toggle() {
    if (stats.running) {
      runRef.current.stop();
      setStats(runRef.current.snapshot());
    } else {
      runRef.current = startLoad(scenario);
      setStats(runRef.current.snapshot());
    }
  }

  const seconds = stats.elapsedMs / 1000;
  const rate = seconds > 0 ? (stats.sent / seconds).toFixed(1) : "0.0";

  return (
    <div className="load-card" data-testid={`load-${name}`}>
      <strong>{scenario.title}</strong>
      <small>{scenario.help}</small>
      <button type="button" className={stats.running ? "stop" : ""} onClick={toggle}>
        {stats.running ? "Stop" : "Start"}
      </button>
      <small className="load-stats">
        Sent {stats.sent} · OK {stats.ok} · Failed {stats.failed} · {rate} req/s ·{" "}
        {seconds.toFixed(0)}s{stats.running ? " (running)" : ""}
      </small>
    </div>
  );
}

export default function LoadTestPanel() {
  return (
    <section className="load-panel" aria-label="Load test">
      <h2>Load test</h2>
      <p className="subtitle">
        Each test runs from this browser tab and stops by itself. Keep the tab open and watch
        <code> kubectl top pods</code> and <code>kubectl get hpa,scaledobject -w</code>.
      </p>
      <div className="load-cards">
        {Object.entries(SCENARIOS).map(([name, scenario]) => (
          <LoadCard key={name} name={name} scenario={scenario} />
        ))}
      </div>
    </section>
  );
}
