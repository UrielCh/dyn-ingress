import type { Config } from "./config";

const HEADERS_JSON = { "Content-Type": "application/json; charset=utf-8" };
const HEADERS_HTML = { "Content-Type": "text/html; charset=utf-8" };

export class WebServer {
  private server: Bun.Server<undefined> | null = null;

  constructor(private readonly config: Config) {}

  public get port(): number | undefined {
    return this.server?.port;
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

      const body = [
        "<html><body>",
        "  <ul>",
        ...list.map((entry) => `    <li><a href="${prefix}${entry}">${entry}</a></li>`),
        "  </ul>",
        "</body></html>",
      ].join("\r\n");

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

    const resp = {
      msg: "unknown url",
      expected: [...this.config.prefixIndex.keys()],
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
