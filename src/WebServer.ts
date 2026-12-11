import pkg from "../package.json";
import type { Config, DiscoveredIngressService } from "./config";
import type { ContainerImageInfo } from "./utils";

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

function acceptsHtml(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("text/html");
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
  --version-bg-light: #e0f2fe;
  --version-bg-dark: #0c4a6e;
  --version-text-light: #0369a1;
  --version-text-dark: #bae6fd;

  --bg: var(--bg-light);
  --surface: var(--surface-light);
  --border: var(--border-light);
  --text: var(--text-light);
  --muted: var(--muted-light);
  --accent: var(--accent-light);
  --hover: var(--hover-light);
  --version-bg: var(--version-bg-light);
  --version-text: var(--version-text-light);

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
    --version-bg: var(--version-bg-dark);
    --version-text: var(--version-text-dark);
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
    --version-bg: light-dark(var(--version-bg-light), var(--version-bg-dark));
    --version-text: light-dark(var(--version-text-light), var(--version-text-dark));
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
  max-width: 56rem;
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

.route-section + .route-section {
  margin-top: 1.75rem;
}

.route-section h2 {
  margin: 0 0 0.65rem;
  font-size: 0.9rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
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
  gap: 0.75rem;
  padding: 0.85rem 1rem;
  color: var(--accent);
  text-decoration: none;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.95rem;
}

.item-list a:hover {
  background-color: var(--hover);
}

.item-list a:focus-visible {
  background-color: var(--hover);
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.item-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem 1rem;
  flex: 1;
  min-width: 0;
}

.item-label {
  font-weight: 500;
  overflow-wrap: anywhere;
}

.item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
}

.meta-pill {
  display: inline-flex;
  align-items: center;
  font-size: 0.75rem;
  line-height: 1.25;
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  background-color: var(--bg);
  color: var(--muted);
}

.image-meta {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  border: 1px solid var(--border);
  overflow: hidden;
  font-size: 0.78rem;
  line-height: 1.25;
  max-width: 100%;
}

.image-name {
  padding: 0.15rem 0.55rem;
  background-color: var(--bg);
  color: var(--text);
  overflow-wrap: anywhere;
}

.image-version {
  padding: 0.15rem 0.55rem;
  background-color: var(--version-bg);
  color: var(--version-text);
  font-weight: 600;
  border-left: 1px solid var(--border);
}

.arrow {
  color: var(--muted);
  flex-shrink: 0;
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

type LinkItem = {
  href: string;
  label: string;
  images: ContainerImageInfo[];
  metaTag?: string;
};

function renderImageBadges(images: ContainerImageInfo[]): string {
  return images
    .map((img) => {
      const nameHtml = `<span class="image-name">${escapeHtml(img.name)}</span>`;
      const versionHtml = img.version ? ` <span class="image-version">${escapeHtml(img.version)}</span>` : "";
      return `<span class="image-meta">${nameHtml}${versionHtml}</span>`;
    })
    .join("");
}

function renderLinkList(items: LinkItem[]): string {
  const rows = items.map((item) => {
    const badges: string[] = [];
    if (item.metaTag) {
      badges.push(`<span class="meta-pill">${escapeHtml(item.metaTag)}</span>`);
    }
    if (item.images.length) {
      badges.push(renderImageBadges(item.images));
    }
    const metaHtml = badges.length ? `<span class="item-meta">${badges.join("")}</span>` : "";
    return `      <li><a href="${escapeHtml(item.href)}"><span class="item-main"><span class="item-label">${escapeHtml(item.label)}</span>${metaHtml}</span><span class="arrow" aria-hidden="true">&rarr;</span></a></li>`;
  });
  return `<ul class="item-list" role="list">\n${rows.join("\n")}\n    </ul>`;
}

function formatDiscoveredServiceLink(
  service: DiscoveredIngressService,
  requestHostname: string,
): LinkItem {
  const sameHost = !service.host || service.host === requestHostname;
  const href = sameHost
    ? service.path
    : `${service.tls ? "https:" : ""}//${service.host}${service.path}`;
  const label = sameHost ? service.path : `${service.host}${service.path}`;
  const metaTag = service.images.length === 0 ? `service: ${service.serviceName}` : undefined;

  return {
    href,
    label,
    images: service.images,
    metaTag,
  };
}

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

  private getDynamicRouteItems(): LinkItem[] {
    const seen = new Set<string>();
    const items: LinkItem[] = [];

    for (const sub of new Set(this.config.prefixIndex.values())) {
      if (seen.has(sub.prefixBase)) continue;
      seen.add(sub.prefixBase);
      const nodeCount = sub.getNodeEntries().length;
      const nodeLabel = nodeCount === 1 ? "1 node" : `${nodeCount} nodes`;
      items.push({
        href: sub.prefixBase,
        label: sub.prefixBase,
        images: sub.getImages(),
        metaTag: nodeCount > 0 ? nodeLabel : undefined,
      });
    }

    return items;
  }

  private getDiscoveredServiceItems(requestHostname: string): LinkItem[] {
    return this.config
      .getDiscoveredIngressServices()
      .map((service) => formatDiscoveredServiceLink(service, requestHostname));
  }

  private buildRootResponse(request: Request, requestHostname: string): Response {
    const dynamicItems = this.getDynamicRouteItems();
    const serviceItems = this.getDiscoveredServiceItems(requestHostname);

    if (!acceptsHtml(request)) {
      const jsonList = [...new Set([...dynamicItems.map((i) => i.href), ...serviceItems.map((i) => i.href)])];
      return new Response(JSON.stringify(jsonList), { status: 200, headers: HEADERS_JSON });
    }

    const total = dynamicItems.length + serviceItems.length;
    const countLabel = total === 1 ? "1 entry" : `${total} entries`;
    const subtitle = serviceItems.length
      ? `Configured ingress routes and detected cluster services (${countLabel}).`
      : `Configured ingress route prefixes (${countLabel}).`;

    let contentHtml: string;
    if (dynamicItems.length && serviceItems.length) {
      contentHtml = [
        '<section class="route-section">',
        "      <h2>Dynamic Routes</h2>",
        `      ${renderLinkList(dynamicItems)}`,
        "    </section>",
        '    <section class="route-section">',
        "      <h2>Detected Services</h2>",
        `      ${renderLinkList(serviceItems)}`,
        "    </section>",
      ].join("\n");
    } else if (dynamicItems.length) {
      contentHtml = renderLinkList(dynamicItems);
    } else if (serviceItems.length) {
      contentHtml = renderLinkList(serviceItems);
    } else {
      contentHtml = '<p class="empty">No routes configured right now.</p>';
    }

    const body = this.renderHtmlPage({
      title: "Routes",
      heading: "Available Routes",
      subtitle,
      pathname: "/",
      contentHtml,
    });

    return new Response(body, { status: 200, headers: HEADERS_HTML });
  }

  /**
   * Build a response containing sub-items as JSON or HTML for browser requests.
   */
  public buildListResponse(request: Request, pathname: string, items: string[], linkItems?: LinkItem[]): Response {
    const list = [...new Set(items)];
    if (!acceptsHtml(request)) {
      return new Response(JSON.stringify(list), { status: 200, headers: HEADERS_JSON });
    }

    let prefix = "";
    if (pathname.endsWith("/")) {
      prefix = pathname === "/" ? "" : "./";
    } else {
      const lastSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
      prefix = `./${lastSegment}/`;
    }

    const resolvedItems: LinkItem[] =
      linkItems ??
      list.map((entry) => ({
        href: prefix + entry,
        label: entry,
        images: [],
      }));

    const isRoot = pathname === "/";
    const heading = isRoot ? "Available Routes" : "Available Nodes";
    const countLabel = resolvedItems.length === 1 ? "1 entry" : `${resolvedItems.length} entries`;
    const subtitle = isRoot
      ? `Configured ingress route prefixes (${countLabel}).`
      : `Active ready nodes for <code>${escapeHtml(pathname)}</code> (${countLabel}).`;

    const contentHtml = resolvedItems.length
      ? renderLinkList(resolvedItems)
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

  public handleRequest(request: Request): Response {
    if (request.method !== "GET") {
      return new Response("404 only support GET", { status: 404, headers: HEADERS_JSON });
    }

    const url = new URL(request.url);
    const { pathname, hostname } = url;
    const sub = this.config.getIngressConfigByPrefixBase(pathname);
    if (sub) {
      const nodeEntries = sub.getNodeEntries();
      const prefix = pathname.endsWith("/")
        ? pathname === "/"
          ? ""
          : "./"
        : `./${pathname.slice(pathname.lastIndexOf("/") + 1)}/`;
      const linkItems: LinkItem[] = nodeEntries.map((entry) => ({
        href: prefix + entry.nodeName,
        label: entry.nodeName,
        images: entry.images,
      }));
      return this.buildListResponse(
        request,
        pathname,
        nodeEntries.map((entry) => entry.nodeName),
        linkItems,
      );
    }

    if (pathname === "/") {
      return this.buildRootResponse(request, hostname);
    }

    const dynamicItems = this.getDynamicRouteItems();
    const serviceItems = this.getDiscoveredServiceItems(hostname);

    if (acceptsHtml(request)) {
      const allItems = [...dynamicItems, ...serviceItems];
      const contentHtml = allItems.length
        ? renderLinkList(allItems)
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

    const expected = [...new Set([...this.config.prefixIndex.keys(), ...serviceItems.map((item) => item.href)])];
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
