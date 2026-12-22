// Links to the other tools. Each one opens in a new tab.
// Change an address at build time with VITE_SIDEKIQ_URL, VITE_GRAFANA_URL
// or VITE_KIBANA_URL. Set one to an empty value to hide that link.
const env = import.meta.env;

const TOOLS = [
  { name: "Sidekiq", url: env.VITE_SIDEKIQ_URL ?? "/sidekiq" },
  { name: "Grafana", url: env.VITE_GRAFANA_URL ?? "http://grafana.localhost" },
  { name: "Kibana", url: env.VITE_KIBANA_URL ?? "http://kibana.localhost" },
].filter((tool) => tool.url);

export default function ToolLinks() {
  return (
    <nav className="tool-links" aria-label="Other tools">
      {TOOLS.map((tool) => (
        <a key={tool.name} href={tool.url} target="_blank" rel="noopener noreferrer">
          {tool.name} ↗
        </a>
      ))}
    </nav>
  );
}
