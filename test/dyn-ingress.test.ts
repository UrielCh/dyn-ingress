import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config } from "../src/config";
import {
  K8sClient,
  loadInClusterConfig,
  loadKubeConfigFile,
  type V1Ingress,
  type V1Pod,
  type V1Service,
} from "../src/k8s";
import { parseContainerImage } from "../src/utils";
import { WebServer } from "../src/WebServer";

type RecordedRequest = {
  method: string;
  path: string;
  authorization: string | null;
  contentType: string | null;
  body: unknown;
};

function createMockK8sCluster(handler?: (req: Request, recorded: RecordedRequest) => Response | undefined) {
  const requests: RecordedRequest[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const rawBody = req.method === "GET" || req.method === "DELETE" ? undefined : await req.text();
      let parsedBody: unknown = rawBody;
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          // keep raw string
        }
      }
      const recorded: RecordedRequest = {
        method: req.method,
        path: url.pathname,
        authorization: req.headers.get("authorization"),
        contentType: req.headers.get("content-type"),
        body: parsedBody,
      };
      requests.push(recorded);

      if (handler) {
        const custom = handler(req, recorded);
        if (custom) return custom;
      }

      return Response.json(parsedBody ?? { status: "Success" });
    },
  });

  const k8s = new K8sClient({
    server: `http://127.0.0.1:${server.port}`,
    token: "test-token",
  });

  return { server, k8s, requests };
}

const sampleEnv: Record<string, string> = {
  "LABEL.all": "1",
  "LABEL.nodename": "nodename",
  HTTP_PORT: "0",
  SELF_SELECTOR: "app=dyn-ingress",
  "INGRESS.default.my-ingress.host": "example.local",
  "INGRESS.default.my-ingress.1.name": "remote-droid",
  "INGRESS.default.my-ingress.1.selector": "app=remote-droid",
  "INGRESS.default.my-ingress.1.prefix": "/remote/NODENAME",
  "INGRESS.default.my-ingress.1.port": "3009",
  "INGRESS.default.my-ingress.1.targetPort": "8009",
};

const cleanupTasks: Array<() => void> = [];

afterEach(() => {
  while (cleanupTasks.length) {
    cleanupTasks.pop()?.();
  }
});

describe("K8sClient", () => {
  test("parses kubeconfig YAML with base64 certs and token", () => {
    const dir = mkdtempSync(join(tmpdir(), "dyn-ingress-test-"));
    cleanupTasks.push(() => rmSync(dir, { recursive: true, force: true }));

    const configPath = join(dir, "config");
    writeFileSync(
      configPath,
      [
        "apiVersion: v1",
        "kind: Config",
        "current-context: prod",
        "clusters:",
        "  - name: prod-cluster",
        "    cluster:",
        "      server: https://k8s.example.com:6443/",
        `      certificate-authority-data: ${Buffer.from("FAKE-CA").toString("base64")}`,
        "contexts:",
        "  - name: prod",
        "    context:",
        "      cluster: prod-cluster",
        "      user: prod-user",
        "users:",
        "  - name: prod-user",
        "    user:",
        "      token: secret-bearer-token",
        `      client-certificate-data: ${Buffer.from("FAKE-CERT").toString("base64")}`,
        `      client-key-data: ${Buffer.from("FAKE-KEY").toString("base64")}`,
      ].join("\n"),
    );

    const opts = loadKubeConfigFile(configPath);
    expect(opts.server).toBe("https://k8s.example.com:6443/");
    expect(opts.ca).toBe("FAKE-CA");
    expect(opts.cert).toBe("FAKE-CERT");
    expect(opts.key).toBe("FAKE-KEY");
    expect(opts.token).toBe("secret-bearer-token");
  });

  test("builds in-cluster server URL for IPv4 and IPv6 hosts", () => {
    const ipv4 = loadInClusterConfig({
      KUBERNETES_SERVICE_HOST: "10.43.0.1",
      KUBERNETES_SERVICE_PORT: "443",
    });
    expect(ipv4.server).toBe("https://10.43.0.1:443");

    const ipv6 = loadInClusterConfig({
      KUBERNETES_SERVICE_HOST: "fd00::1",
      KUBERNETES_SERVICE_PORT: "443",
    });
    expect(ipv6.server).toBe("https://[fd00::1]:443");
  });

  test("streams split NDJSON chunks via watch()", async () => {
    const { server, k8s } = createMockK8sCluster((req) => {
      const url = new URL(req.url);
      if (url.searchParams.get("watch") === "true") {
        const line1 = JSON.stringify({ type: "ADDED", object: { metadata: { name: "pod-1" } } });
        const line2 = JSON.stringify({ type: "DELETED", object: { metadata: { name: "pod-2" } } });
        const combined = `${line1}\n${line2}\n`;
        const splitAt = Math.floor(combined.length / 2);
        const encoder = new TextEncoder();

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(combined.slice(0, splitAt)));
            controller.enqueue(encoder.encode(combined.slice(splitAt)));
            controller.close();
          },
        });
        return new Response(stream, { headers: { "Content-Type": "application/json" } });
      }
      return undefined;
    });
    cleanupTasks.push(() => void server.stop());

    const events: Array<{ phase: string; name?: string }> = [];
    await k8s.watch<V1Pod>("/api/v1/namespaces/default/pods", (phase, pod) => {
      events.push({ phase, name: pod.metadata?.name });
    });

    expect(events).toEqual([
      { phase: "ADDED", name: "pod-1" },
      { phase: "DELETED", name: "pod-2" },
    ]);
  });
});

describe("Config", () => {
  test("parses ingress rules, host, and prefix index from env", () => {
    const { server, k8s } = createMockK8sCluster();
    cleanupTasks.push(() => void server.stop());

    const config = new Config(k8s, sampleEnv);
    expect(config.LABEL_ALL).toBe(true);
    expect(config.LABEL_NODE_NAME).toBe("nodename");
    expect(config.HTTP_PORT).toBe(0);
    expect([...config.namespaces]).toEqual(["default"]);

    const ingressConf = config.ingresses.get("default.my-ingress");
    expect(ingressConf).toBeDefined();
    expect(ingressConf?.virtualHost).toBe("example.local");

    const routeSet = ingressConf?.configs.get(1);
    expect(routeSet?.name).toBe("remote-droid");
    expect(routeSet?.selectorKey).toBe("app");
    expect(routeSet?.selectorValue).toBe("remote-droid");
    expect(routeSet?.port).toBe(3009);
    expect(routeSet?.targetPort).toBe(8009);
    expect(routeSet?.prefixBase).toBe("/remote/");

    expect(config.getIngressConfigByPrefixBase("/remote/")).toBe(routeSet);
    expect(config.getIngressConfigByPrefixBase("/remote")).toBe(routeSet);
  });

  test("validates port and targetPort ranges", () => {
    const { server, k8s } = createMockK8sCluster();
    cleanupTasks.push(() => void server.stop());

    expect(
      () =>
        new Config(k8s, {
          ...sampleEnv,
          "INGRESS.default.my-ingress.1.targetPort": "99999",
        }),
    ).toThrow(/targetPort/);

    expect(
      () =>
        new Config(k8s, {
          ...sampleEnv,
          "INGRESS.default.my-ingress.1.prefix": "no-leading-slash/NODENAME",
        }),
    ).toThrow(/prefix/);
  });

  test("creates or replaces self service on 409 conflict", async () => {
    let postAttempts = 0;
    const { server, k8s, requests } = createMockK8sCluster((_req, rec) => {
      if (rec.method === "POST" && rec.path === "/api/v1/namespaces/default/services") {
        postAttempts++;
        return Response.json({ kind: "Status", code: 409, message: "already exists" }, { status: 409 });
      }
      return undefined;
    });
    cleanupTasks.push(() => void server.stop());

    const config = new Config(k8s, sampleEnv);
    await config.init();

    expect(postAttempts).toBe(1);
    expect(config.selfServiceName).toBe("dynx-dyn-ingress-service");
    const putReq = requests.find(
      (r) => r.method === "PUT" && r.path === "/api/v1/namespaces/default/services/dynx-dyn-ingress-service",
    );
    expect(putReq).toBeDefined();
    expect(putReq?.authorization).toBe("Bearer test-token");
  });

  test("labels pods with JSON Patch, creates pod service, and updates ingress", async () => {
    const { server, k8s, requests } = createMockK8sCluster();
    cleanupTasks.push(() => void server.stop());

    const config = new Config(k8s, sampleEnv);
    await config.init();

    const ingressConf = config.ingresses.get("default.my-ingress");
    expect(ingressConf).toBeDefined();

    const baseIngress: V1Ingress = {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        name: "my-ingress",
        namespace: "default",
        resourceVersion: "42",
        uid: "abc-123",
      },
      spec: {
        rules: [{ host: "example.local", http: { paths: [] } }],
      },
    };
    if (!ingressConf) throw new Error("expected ingressConf");
    ingressConf.ingress = baseIngress;

    const readyPod: V1Pod = {
      metadata: {
        name: "remote-droid-abcde",
        namespace: "default",
        generateName: "remote-droid-",
        labels: { app: "remote-droid" },
      },
      spec: {
        nodeName: "worker-1",
        containers: [],
      },
      status: {
        conditions: [{ type: "Ready", status: "True" }],
      },
    };

    const matched = await config.ensurePodLabel(readyPod);
    expect(matched).toHaveLength(1);

    // Wait briefly for async addPodService triggered inside visitPod
    await Bun.sleep(50);

    // Trigger ingress update directly instead of waiting for 500ms debounce
    await ingressConf.updateIngress();

    const patchReq = requests.find(
      (r) => r.method === "PATCH" && r.path === "/api/v1/namespaces/default/pods/remote-droid-abcde",
    );
    expect(patchReq).toBeDefined();
    expect(patchReq?.contentType).toContain("application/json-patch+json");
    expect(patchReq?.body).toEqual([{ op: "add", path: "/metadata/labels/nodename", value: "worker-1" }]);

    const svcReq = requests.find(
      (r) =>
        r.method === "POST" &&
        r.path === "/api/v1/namespaces/default/services" &&
        (r.body as { metadata?: { name?: string } })?.metadata?.name === "remote-droid-service-worker-1",
    );
    expect(svcReq).toBeDefined();
    expect((svcReq?.body as { spec?: { ports?: Array<{ protocol: string; port: number; targetPort: number }> } })?.spec?.ports).toEqual([
      { protocol: "TCP", port: 3009, targetPort: 8009 },
    ]);

    const ingressPut = requests.find(
      (r) => r.method === "PUT" && r.path === "/apis/networking.k8s.io/v1/namespaces/default/ingresses/my-ingress",
    );
    expect(ingressPut).toBeDefined();
    const updatedIngress = ingressPut?.body as V1Ingress;
    const paths = updatedIngress.spec?.rules?.[0]?.http?.paths ?? [];
    expect(paths.map((p) => p.path)).toEqual(["/remote/worker-1", "/remote/", "/remote"]);
    expect(updatedIngress.metadata?.resourceVersion).toBeUndefined();
  });
});

describe("WebServer", () => {
  test("serves JSON and HTML listings and 404s via Bun.serve", async () => {
    const { server: k8sServer, k8s } = createMockK8sCluster();
    cleanupTasks.push(() => void k8sServer.stop());

    const config = new Config(k8s, sampleEnv);
    const routeSet = config.getIngressConfigByPrefixBase("/remote");
    routeSet?.nodeList.set("pod-1", { nodeName: "node-a" });
    routeSet?.nodeList.set("pod-2", { nodeName: "node-b" });

    const webServer = new WebServer(config);
    webServer.start();
    cleanupTasks.push(() => webServer.stop());

    const baseUrl = `http://127.0.0.1:${webServer.port}`;

    const rootRes = await fetch(`${baseUrl}/`);
    expect(rootRes.status).toBe(200);
    expect(await rootRes.json()).toEqual(["/remote/"]);

    const jsonRes = await fetch(`${baseUrl}/remote`);
    expect(jsonRes.status).toBe(200);
    expect(await jsonRes.json()).toEqual(["node-a", "node-b"]);

    const htmlRes = await fetch(`${baseUrl}/remote`, { headers: { Accept: "text/html" } });
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain('<meta name="generator" content="dyn-ingress ');
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain("<header>");
    expect(html).toContain("<main>");
    expect(html).toContain("<footer>");
    expect(html).toContain("Generated by <strong>dyn-ingress</strong>");
    expect(html).toContain('href="./remote/node-a"');
    expect(html).toContain('href="./remote/node-b"');

    const htmlNotFoundRes = await fetch(`${baseUrl}/unknown`, { headers: { Accept: "text/html" } });
    expect(htmlNotFoundRes.status).toBe(404);
    const htmlNotFound = await htmlNotFoundRes.text();
    expect(htmlNotFound).toContain("404");
    expect(htmlNotFound).toContain('href="/remote/"');

    const notFoundRes = await fetch(`${baseUrl}/unknown`);
    expect(notFoundRes.status).toBe(404);
    expect((await notFoundRes.json()) as { msg: string }).toMatchObject({ msg: "unknown url" });

    const postRes = await fetch(`${baseUrl}/`, { method: "POST" });
    expect(postRes.status).toBe(404);
  });

  test("discovers external ingresses (e.g. dozzle) and renders image name and version in HTML pages", async () => {
    const { server: k8sServer, k8s } = createMockK8sCluster();
    cleanupTasks.push(() => void k8sServer.stop());

    const env: Record<string, string> = {
      "LABEL.all": "1",
      "LABEL.nodename": "nodename",
      HTTP_PORT: "0",
      SELF_SELECTOR: "app=dyn-ingress",
      "INGRESS.default.remote-droid-ingress.host": "",
      "INGRESS.default.remote-droid-ingress.1.name": "remote-droid",
      "INGRESS.default.remote-droid-ingress.1.selector": "app=remote-droid",
      "INGRESS.default.remote-droid-ingress.1.prefix": "/remote/NODENAME",
      "INGRESS.default.remote-droid-ingress.1.port": "3009",
      "INGRESS.default.remote-droid-ingress.1.targetPort": "3009",
    };

    const config = new Config(k8s, env);
    await config.init();

    // Managed ingress (contains self root, advertising roots, and per-node route)
    const managedIngress: V1Ingress = {
      metadata: { name: "remote-droid-ingress", namespace: "default" },
      spec: {
        ingressClassName: "traefik",
        rules: [
          {
            http: {
              paths: [
                { path: "/", pathType: "Exact", backend: { service: { name: "dynx-dyn-ingress-service", port: { number: 8080 } } } },
                { path: "/remote/", pathType: "Exact", backend: { service: { name: "dynx-dyn-ingress-service", port: { number: 8080 } } } },
                { path: "/remote", pathType: "Exact", backend: { service: { name: "dynx-dyn-ingress-service", port: { number: 8080 } } } },
                { path: "/remote/worker-1", pathType: "Prefix", backend: { service: { name: "remote-droid-service-worker-1", port: { number: 3009 } } } },
              ],
            },
          },
        ],
      },
    };
    config.visitIngress("default", managedIngress);

    // External dozzle ingress, service, and pod
    const dozzleIngress: V1Ingress = {
      metadata: { name: "dozzle-ingress", namespace: "default" },
      spec: {
        ingressClassName: "traefik",
        rules: [
          {
            http: {
              paths: [
                { path: "/dozzle", pathType: "Prefix", backend: { service: { name: "dozzle", port: { number: 8080 } } } },
              ],
            },
          },
        ],
      },
    };
    const dozzleService: V1Service = {
      metadata: { name: "dozzle", namespace: "default" },
      spec: {
        selector: { app: "dozzle" },
        ports: [{ port: 8080, targetPort: "http", protocol: "TCP" }],
      },
    };
    const dozzlePod: V1Pod = {
      metadata: {
        name: "dozzle-7f9b8c-xyz12",
        namespace: "default",
        generateName: "dozzle-7f9b8c-",
        labels: { app: "dozzle" },
      },
      spec: {
        nodeName: "control-plane-1",
        containers: [{ name: "dozzle", image: "amir20/dozzle:latest" }],
      },
      status: {
        phase: "Running",
        conditions: [{ type: "Ready", status: "True" }],
      },
    };

    // External virtual-host TLS ingress with no pods yet
    const grafanaIngress: V1Ingress = {
      metadata: { name: "grafana-ingress", namespace: "default" },
      spec: {
        tls: [{ hosts: ["grafana.example.local"], secretName: "grafana-tls" }],
        rules: [
          {
            host: "grafana.example.local",
            http: {
              paths: [
                { path: "/grafana", pathType: "Prefix", backend: { service: { name: "grafana", port: { number: 3000 } } } },
              ],
            },
          },
        ],
      },
    };

    // Dynamic remote-droid pod
    const remoteDroidPod: V1Pod = {
      metadata: {
        name: "remote-droid-abc12",
        namespace: "default",
        generateName: "remote-droid-",
        labels: { app: "remote-droid" },
      },
      spec: {
        nodeName: "worker-1",
        containers: [{ name: "remote-droid", image: "urielch/remote-droid:1.4.2" }],
      },
      status: {
        phase: "Running",
        conditions: [{ type: "Ready", status: "True" }],
      },
    };

    config.visitIngress("default", dozzleIngress);
    config.visitIngress("default", grafanaIngress);
    config.visitService("default", dozzleService);
    config.visitPod(dozzlePod);
    config.visitPod(remoteDroidPod);

    const discovered = config.getDiscoveredIngressServices();
    expect(discovered).toHaveLength(2);
    expect(discovered[0]).toMatchObject({
      ingressName: "dozzle-ingress",
      path: "/dozzle",
      serviceName: "dozzle",
      images: [{ name: "amir20/dozzle", version: "latest", raw: "amir20/dozzle:latest" }],
    });
    expect(discovered[1]).toMatchObject({
      ingressName: "grafana-ingress",
      host: "grafana.example.local",
      path: "/grafana",
      tls: true,
      serviceName: "grafana",
      images: [],
    });

    const webServer = new WebServer(config);
    webServer.start();
    cleanupTasks.push(() => webServer.stop());

    const baseUrl = `http://127.0.0.1:${webServer.port}`;

    // Root JSON includes dynamic routes and discovered services
    const rootJsonRes = await fetch(`${baseUrl}/`);
    expect(rootJsonRes.status).toBe(200);
    expect(await rootJsonRes.json()).toEqual([
      "/remote/",
      "/dozzle",
      "https://grafana.example.local/grafana",
    ]);

    // Root HTML displays dynamic routes and detected services with image name + version
    const rootHtmlRes = await fetch(`${baseUrl}/`, { headers: { Accept: "text/html" } });
    expect(rootHtmlRes.status).toBe(200);
    const rootHtml = await rootHtmlRes.text();
    expect(rootHtml).toContain("<h2>Dynamic Routes</h2>");
    expect(rootHtml).toContain("<h2>Detected Services</h2>");
    expect(rootHtml).toContain('href="/remote/"');
    expect(rootHtml).toContain('<span class="image-name">urielch/remote-droid</span> <span class="image-version">1.4.2</span>');
    expect(rootHtml).toContain('href="/dozzle"');
    expect(rootHtml).toContain('<span class="image-name">amir20/dozzle</span> <span class="image-version">latest</span>');
    expect(rootHtml).toContain('href="https://grafana.example.local/grafana"');
    expect(rootHtml).toContain("service: grafana");

    // Node list page shows image name + version for each node while JSON remains string[]
    const remoteJsonRes = await fetch(`${baseUrl}/remote`);
    expect(await remoteJsonRes.json()).toEqual(["worker-1"]);

    const remoteHtmlRes = await fetch(`${baseUrl}/remote`, { headers: { Accept: "text/html" } });
    expect(remoteHtmlRes.status).toBe(200);
    const remoteHtml = await remoteHtmlRes.text();
    expect(remoteHtml).toContain('href="./remote/worker-1"');
    expect(remoteHtml).toContain('<span class="image-name">urielch/remote-droid</span> <span class="image-version">1.4.2</span>');

    // 404 HTML page also lists discovered services with image/version
    const notFoundHtmlRes = await fetch(`${baseUrl}/nope`, { headers: { Accept: "text/html" } });
    expect(notFoundHtmlRes.status).toBe(404);
    const notFoundHtml = await notFoundHtmlRes.text();
    expect(notFoundHtml).toContain('href="/dozzle"');
    expect(notFoundHtml).toContain("amir20/dozzle");
    expect(notFoundHtml).toContain("latest");

    // Deleting the ingress removes the discovered link
    config.visitIngress("default", dozzleIngress, true);
    const afterDeleteRes = await fetch(`${baseUrl}/`);
    expect(await afterDeleteRes.json()).toEqual([
      "/remote/",
      "https://grafana.example.local/grafana",
    ]);
  });
});

describe("parseContainerImage", () => {
  test("parses registry ports, tags, digests, and fallback versions", () => {
    expect(parseContainerImage("amir20/dozzle:latest")).toEqual({
      name: "amir20/dozzle",
      version: "latest",
      raw: "amir20/dozzle:latest",
    });

    expect(parseContainerImage("registry.example.com:5000/org/app:v2.3.1")).toEqual({
      name: "registry.example.com:5000/org/app",
      version: "v2.3.1",
      raw: "registry.example.com:5000/org/app:v2.3.1",
    });

    expect(parseContainerImage("registry.example.com:5000/org/app")).toEqual({
      name: "registry.example.com:5000/org/app",
      raw: "registry.example.com:5000/org/app",
    });

    expect(parseContainerImage("nginx", "1.27.0")).toEqual({
      name: "nginx",
      version: "1.27.0",
      raw: "nginx",
    });

    expect(parseContainerImage("ghcr.io/org/app:2.1.0@sha256:0123456789abcdef012345")).toEqual({
      name: "ghcr.io/org/app",
      version: "2.1.0",
      raw: "ghcr.io/org/app:2.1.0@sha256:0123456789abcdef012345",
    });

    expect(parseContainerImage("ghcr.io/org/app@sha256:0123456789abcdef012345")).toEqual({
      name: "ghcr.io/org/app",
      version: "sha256:0123456789ab",
      raw: "ghcr.io/org/app@sha256:0123456789abcdef012345",
    });
  });
});
