import pkg from "../package.json";
import type { Config } from "./config";

const GENERATOR_NAME = "dyn-ingress";
const GENERATOR_VERSION = pkg.version;

const HEADERS_JSON = { "Content-Type": "application/json; charset=utf-8" };
const HEADERS_HTML = { "Content-Type": "text/html; charset=utf-8" };

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const PAGE_STYLES = `:root {
  --bg-light: #f8fafc;
  --bg-dark: #0f172a;
  --surface-light: #ffffff;
  --surface-dark: #1e293b;
  --border-light: #e2e8f0;
  --border-dark: #334155;
  --text-light: #0f172a;
  --text-dark: #f1f5f9;
  --muted-light: #475569;
  --muted-dark: #94a3b8;
  --accent-light: #0369a1;
  --accent-dark: #38bdf8;
  --hover-light: #f1f5f9;
  --hover-dark: #273549;

  --bg: var(--bg-light);
  --surface: var(--surface-light);
  --border: var(--border-light);
  --text: var(--text-light);
  --muted: var(--muted-light);
  --accent: var(--accent-light);
  --hover: var(--hover-light);

  color-scheme: light dark;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: var(--bg-dark);
    --surface: var(--surface-dark);
    --border: var(--border-dark);
    --text: var(--text-dark);
    --muted: var(--muted-dark);
    --accent: var(--accent-dark);
    --hover: var(--hover-dark);
  }
}

@supports (color: light-dark(white, black)) {
  :root {
    --bg: light-dark(var(--bg-light), var(--bg-dark));
    --surface: light-dark(var(--surface-light), var(--surface-dark));
    --border: light-dark(var(--border-light), var(--border-dark));
    --text: light-dark(var(--text-light), var(--text-dark));
    --muted: light-dark(var(--muted-light), var(--muted-dark));
    --accent: light-dark(var(--accent-light), var(--accent-dark));
    --hover: light-dark(var(--hover-light), var(--hover-dark));
  }
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  line-height: 1.5;
  background-color: var(--bg);
  color: var(--text);
}

header {
  background-color: var(--surface);
  border-bottom: 1px solid var(--border);
  padding: 1rem 1.5rem;
}

.header-inner,
main,
.footer-inner {
  width: 100%;
  max-width: 48rem;
  margin-inline: auto;
}

.header-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 700;
  font-size: 1.05rem;
  color: var(--text);
  text-decoration: none;
}

.brand:hover {
  color: var(--accent);
}

.badge {
  font-size: 0.75rem;
  font-weight: 600;
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--muted);
}

main {
  flex: 1;
  padding: 2rem 1.5rem;
}

h1 {
  margin: 0 0 0.5rem;
  font-size: 1.5rem;
  font-weight: 600;
}

.subtitle {
  margin: 0 0 1.5rem;
  color: var(--muted);
  font-size: 0.95rem;
}

code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.9em;
  padding: 0.15rem 0.4rem;
  border-radius: 0.25rem;
  background-color: var(--surface);
  border: 1px solid var(--border);
}

.item-list {
  list-style: none;
  margin: 0;
  padding: 0;
  background-color: var(--surface);
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  overflow: hidden;
}

.item-list li + li {
  border-top: 1px solid var(--border);
}

.item-list a {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.85rem 1rem;
  color: var(--accent);
  text-decoration: none;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.95rem;
}

.item-list a:hover,
.item-list a:focus-visible {
  background-color: var(--hover);
  outline: none;
}

.item-list a:focus-visible {
  box-shadow: inset 3px 0 0 var(--accent);
}

.arrow {
  color: var(--muted);
}

.empty {
  margin: 0;
  padding: 1.25rem 1rem;
  background-color: var(--surface);
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  color: var(--muted);
}

footer {
  border-top: 1px solid var(--border);
  background-color: var(--surface);
  padding: 1rem 1.5rem;
  color: var(--muted);
  font-size: 0.85rem;
}

.footer-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

header nav a,
footer a {
  color: var(--accent);
  text-decoration: none;
  font-size: 0.9rem;
}

header nav a:hover,
footer a:hover {
  text-decoration: underline;
}`;

type HtmlPageOptions = {
  title: string;
  heading: string;
  subtitle: string;
  pathname: string;
  contentHtml: string;
};

export class WebServer {
  private server: Bun.Server<undefined> | null = null;

  constructor(private readonly config: Config) {}

  public get port(): number | undefined {
    return this.server?.port;
  }

  private renderHtmlPage({ title, heading, subtitle, pathname, contentHtml }: HtmlPageOptions): string {
    const serviceInfo = this.config.selfServiceName
      ? `<span>Service: <code>${escapeHtml(this.config.selfServiceName)}</code></span>`
      : "";
    const navLink = pathname !== "/" ? `<nav aria-label="Primary"><a href="/">All routes</a></nav>` : "";

    return [
      "<!DOCTYPE html>",
      '<html lang="en">',
      "<head>",
      '  <meta charset="utf-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
      '  <meta name="color-scheme" content="light dark">',
      `  <meta name="generator" content="${GENERATOR_NAME} ${escapeHtml(GENERATOR_VERSION)}">`,
      `  <title>${escapeHtml(title)} — ${GENERATOR_NAME}</title>`,
      `  <style>${PAGE_STYLES}</style>`,
      "</head>",
      "<body>",
      "  <header>",
      '    <div class="header-inner">',
      `      <a class="brand" href="/">${GENERATOR_NAME} <span class="badge">v${escapeHtml(GENERATOR_VERSION)}</span></a>`,
      `      ${navLink}`,
      "    </div>",
      "  </header>",
      "  <main>",
      `    <h1>${escapeHtml(heading)}</h1>`,
      `    <p class="subtitle">${subtitle}</p>`,
      `    ${contentHtml}`,
      "  </main>",
      "  <footer>",
      '    <div class="footer-inner">',
      `      <span>Generated by <strong>${GENERATOR_NAME}</strong> v${escapeHtml(GENERATOR_VERSION)}</span>`,
      `      ${serviceInfo}`,
      "    </div>",
      "  </footer>",
      "</body>",
      "</html>",
    ].join("\n");
  }

  /**
   * Build a response containing sub-items as JSON or HTML for browser requests.
   */
  public buildListResponse(request: Request, pathname: string, items: string[]): Response {
    const list = [...new Set(items)];
    const accept = request.headers.get("accept") ?? "";
    const useHTML = accept.startsWith("text/html");

    if (useHTML) {
      let prefix = "";
      if (pathname.endsWith("/")) {
        prefix = pathname === "/" ? "" : "./";
      } else {
        const lastSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
        prefix = `./${lastSegment}/`;
      }

      const isRoot = pathname === "/";
      const heading = isRoot ? "Available Routes" : "Available Nodes";
      const countLabel = list.length === 1 ? "1 entry" : `${list.length} entries`;
      const subtitle = isRoot
        ? `Configured ingress route prefixes (${countLabel}).`
        : `Active ready nodes for <code>${escapeHtml(pathname)}</code> (${countLabel}).`;

      const contentHtml = list.length
        ? `<ul class="item-list">\n${list
            .map(
              (entry) =>
                `      <li><a href="${escapeHtml(prefix + entry)}"><span>${escapeHtml(entry)}</span><span class="arrow" aria-hidden="true">&rarr;</span></a></li>`,
            )
            .join("\n")}\n    </ul>`
        : `<p class="empty">No ${isRoot ? "routes configured" : "ready nodes available"} right now.</p>`;

      const body = this.renderHtmlPage({
        title: isRoot ? "Routes" : pathname,
        heading,
        subtitle,
        pathname,
        contentHtml,
      });

      return new Response(body, { status: 200, headers: HEADERS_HTML });
    }

    return new Response(JSON.stringify(list), { status: 200, headers: HEADERS_JSON });
  }

  public handleRequest(request: Request): Response {
    if (request.method !== "GET") {
      return new Response("404 only support GET", { status: 404, headers: HEADERS_JSON });
    }

    const { pathname } = new URL(request.url);
    const sub = this.config.getIngressConfigByPrefixBase(pathname);
    if (sub) {
      return this.buildListResponse(request, pathname, sub.getNodeNames());
    }

    if (pathname === "/") {
      const prefixes = [...this.config.prefixIndex.values()].map((item) => item.prefixBase);
      return this.buildListResponse(request, pathname, prefixes);
    }

    const expected = [...this.config.prefixIndex.keys()];
    const accept = request.headers.get("accept") ?? "";
    if (accept.startsWith("text/html")) {
      const uniquePrefixes = [...new Set([...this.config.prefixIndex.values()].map((item) => item.prefixBase))];
      const contentHtml = uniquePrefixes.length
        ? `<ul class="item-list">\n${uniquePrefixes
            .map(
              (entry) =>
                `      <li><a href="${escapeHtml(entry)}"><span>${escapeHtml(entry)}</span><span class="arrow" aria-hidden="true">&rarr;</span></a></li>`,
            )
            .join("\n")}\n    </ul>`
        : '<p class="empty">No routes are currently configured.</p>';

      const body = this.renderHtmlPage({
        title: "404 Not Found",
        heading: "404 — Route Not Found",
        subtitle: `Unknown path <code>${escapeHtml(pathname)}</code>. Select one of the available routes below:`,
        pathname,
        contentHtml,
      });
      return new Response(body, { status: 404, headers: HEADERS_HTML });
    }

    const resp = {
      msg: "unknown url",
      expected,
      url: pathname,
    };
    return new Response(JSON.stringify(resp), { status: 404, headers: HEADERS_JSON });
  }

  public start(): void {
    this.server = Bun.serve({
      port: this.config.HTTP_PORT,
      fetch: (request) => this.handleRequest(request),
    });
    console.log(`Listening to port: ${this.server.port} for service "${this.config.selfServiceName}"`);
  }

  public stop(): void {
    if (this.server) {
      void this.server.stop();
      this.server = null;
    }
  }
}
