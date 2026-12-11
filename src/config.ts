import { IngressConfig } from "./IngressConfig";
import type { IngressRouteSetConf } from "./IngressRouteSetConf";
import { K8sApiError, type K8sClient, type V1Ingress, type V1Pod, type V1Service } from "./k8s";
import {
  type ContainerImageInfo,
  deduplicateImages,
  extractPodImages,
  isPodReady,
  logWatchError,
} from "./utils";

export type DiscoveredIngressService = {
  namespace: string;
  ingressName: string;
  host: string;
  path: string;
  pathType: string;
  tls: boolean;
  serviceName: string;
  servicePort?: number | string;
  images: ContainerImageInfo[];
};

export class Config {
  public readonly LABEL_NODE_NAME: string;
  public readonly SELF_SELECTOR: string;
  public readonly k8s: K8sClient;
  /**
   * If set, adds the node name label to all pods in the watched namespaces.
   */
  public readonly LABEL_ALL: boolean;
  public readonly HTTP_PORT: number;
  public readonly ingresses = new Map<string, IngressConfig>();

  #selfServiceName = "";
  #namespaces = new Set<string>();
  #prefixIndex?: Map<string, IngressRouteSetConf>;
  #watchAbort = new AbortController();
  #allIngresses = new Map<string, V1Ingress>();
  #services = new Map<string, V1Service>();
  #pods = new Map<string, V1Pod>();

  constructor(
    k8s: K8sClient,
    env: Record<string, string | undefined> = Bun.env,
  ) {
    this.k8s = k8s;
    this.LABEL_NODE_NAME = env["LABEL.nodename"] || env["LABEL_NODE_NAME"] || "nodename";
    this.LABEL_ALL = Boolean(env["LABEL.all"]);
    this.SELF_SELECTOR = env["SELF_SELECTOR"] || "";

    if (env["NAMESPACE"]) {
      this.addNamespaces(env["NAMESPACE"], 'discover key "NAMESPACE"');
    }

    const parsedPort = Number(env["HTTP_PORT"]);
    this.HTTP_PORT = Number.isNaN(parsedPort) ? 8080 : (env["HTTP_PORT"] !== undefined ? parsedPort : 8080);

    // INGRESS.<namespace>.<ingressName>.host
    const hostRegexp = /^INGRESS\.([^.]+)\.([^.]+)\.host$/;
    // INGRESS.<namespace>.<ingressName>.<id>.<key>
    const routeRegexp = /^INGRESS\.([^.]+)\.([^.]+)\.(\d+)\.([^.]+)$/;

    for (const key of Object.keys(env)) {
      const hostMatch = key.match(hostRegexp);
      if (hostMatch) {
        const [, namespace, ingressName] = hostMatch;
        if (!namespace || !ingressName) continue;
        const slot = this.getOrCreateIngress(namespace, ingressName, `discover key: "${key}"`);
        slot.virtualHost = env[key] ?? "";
        continue;
      }

      const routeMatch = key.match(routeRegexp);
      if (!routeMatch) continue;
      const [, namespace, ingressName, idStr, field] = routeMatch;
      if (!namespace || !ingressName || !idStr || !field) continue;

      const slot = this.getOrCreateIngress(namespace, ingressName, `discover key: "${key}"`);
      slot.create(Number(idStr)).set(field, env[key]);
    }

    this.validate();
  }

  private getOrCreateIngress(namespace: string, ingressName: string, reason: string): IngressConfig {
    const ingressKey = `${namespace}.${ingressName}`;
    this.addNamespaces(namespace, reason);
    let slot = this.ingresses.get(ingressKey);
    if (!slot) {
      slot = new IngressConfig(this, namespace, ingressName);
      this.ingresses.set(ingressKey, slot);
    }
    return slot;
  }

  public get selfServiceName(): string {
    return this.#selfServiceName;
  }

  public get namespaces(): ReadonlySet<string> {
    return this.#namespaces;
  }

  public stop(): void {
    this.#watchAbort.abort();
  }

  public async init(): Promise<void> {
    if (!this.SELF_SELECTOR) return;
    const idx = this.SELF_SELECTOR.indexOf("=");
    if (idx === -1) {
      throw new Error("invalid configuration SELF_SELECTOR must look like app=dyn-ingress");
    }
    const key = this.SELF_SELECTOR.substring(0, idx);
    const value = this.SELF_SELECTOR.substring(idx + 1);
    this.#selfServiceName = `dynx-${value}-service`;

    const body: V1Service = {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: this.#selfServiceName },
      spec: {
        selector: {
          [key]: value,
        },
        ports: [{ protocol: "TCP", port: this.HTTP_PORT, targetPort: this.HTTP_PORT }],
      },
    };

    for (const namespace of this.#namespaces) {
      try {
        await this.k8s.createNamespacedService(namespace, body);
      } catch (error: unknown) {
        if (error instanceof K8sApiError && error.statusCode === 409) {
          try {
            await this.k8s.replaceNamespacedService(namespace, this.#selfServiceName, body);
          } catch (replaceError: unknown) {
            await logWatchError(`PUT /api/v1/namespaces/${namespace}/services/${this.#selfServiceName}`, replaceError, 0);
          }
        } else {
          await logWatchError(`POST /api/v1/namespaces/${namespace}/services`, error, 0);
        }
      }
    }
  }

  private addNamespaces(namespace: string, reason: string): void {
    if (!this.#namespaces.has(namespace)) {
      console.log(`Watching namespace "${namespace}" caused by ${reason}`);
      this.#namespaces.add(namespace);
    }
  }

  /**
   * Validate all configuration and throw if configuration is inconsistent.
   */
  public validate(): void {
    for (const [id, ing] of this.ingresses.entries()) {
      ing.validate(`INGRESS.${id}`);
      console.log(`"INGRESS.${id}" ingress config is valid`);
    }
  }

  // Ingress watch section

  public visitIngress(namespace: string, ingress: V1Ingress, removed?: boolean): void {
    const ingressName = ingress.metadata?.name;
    if (!ingressName) return;

    const resourceKey = `${namespace}/${ingressName}`;
    if (removed) {
      this.#allIngresses.delete(resourceKey);
    } else {
      this.#allIngresses.set(resourceKey, ingress);
    }

    const ingressKey = `${namespace}.${ingressName}`;
    const ingressData = this.ingresses.get(ingressKey);
    if (!ingressData) return;
    if (removed) {
      ingressData.ingress = null;
      ingressData.prevNode = "";
    } else {
      if (!ingressData.ingress) console.log(`Attach to ingress "${ingressKey}"`);
      ingressData.ingress = ingress;
    }
  }

  public watchIngresses(): void {
    if (!this.#namespaces.size) {
      console.log("ingresses feature not configured");
      return;
    }
    console.log(`Start watching ingress in namespaces ${JSON.stringify([...this.#namespaces].join(", "))}`);
    for (const namespace of this.#namespaces) void this.watchIngress(namespace);
  }

  private async watchIngress(namespace: string): Promise<void> {
    const url = `/apis/networking.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/ingresses`;
    let errorCnt = 0;

    while (!this.#watchAbort.signal.aborted) {
      try {
        await this.k8s.watch<V1Ingress>(
          url,
          (phase, ingress) => {
            this.visitIngress(namespace, ingress, phase === "DELETED");
          },
          { signal: this.#watchAbort.signal },
        );
        errorCnt = 0;
      } catch (error: unknown) {
        if (this.#watchAbort.signal.aborted) return;
        await logWatchError(url, error, ++errorCnt);
      }
    }
  }

  // Service watch section

  public visitService(namespace: string, service: V1Service, removed?: boolean): void {
    const serviceName = service.metadata?.name;
    if (!serviceName) return;

    const resourceKey = `${namespace}/${serviceName}`;
    if (removed) {
      this.#services.delete(resourceKey);
    } else {
      this.#services.set(resourceKey, service);
    }
  }

  public watchServices(): void {
    if (!this.#namespaces.size) return;
    console.log(`Start watching services in namespaces ${[...this.#namespaces].join(", ")}`);
    for (const namespace of this.#namespaces) void this.watchService(namespace);
  }

  private async watchService(namespace: string): Promise<void> {
    const url = `/api/v1/namespaces/${encodeURIComponent(namespace)}/services`;
    let errorCnt = 0;

    while (!this.#watchAbort.signal.aborted) {
      try {
        await this.k8s.watch<V1Service>(
          url,
          (phase, service) => {
            this.visitService(namespace, service, phase === "DELETED");
          },
          { signal: this.#watchAbort.signal },
        );
        errorCnt = 0;
      } catch (error: unknown) {
        if (this.#watchAbort.signal.aborted) return;
        await logWatchError(url, error, ++errorCnt);
      }
    }
  }

  // Pod watch section

  public visitPod(pod: V1Pod, removed?: boolean, defaultNamespace?: string): IngressRouteSetConf[] {
    const podNamespace = pod.metadata?.namespace ?? defaultNamespace;
    const podName = pod.metadata?.name;
    if (podNamespace && podName) {
      const resourceKey = `${podNamespace}/${podName}`;
      if (removed) {
        this.#pods.delete(resourceKey);
      } else {
        this.#pods.set(resourceKey, pod);
      }
    }

    const routes: IngressRouteSetConf[] = [];
    for (const child of this.ingresses.values()) {
      const matched = child.visitPod(pod, removed);
      if (matched.length) routes.push(...matched);
    }
    return routes;
  }

  public getPodsBySelector(namespace: string, selector: Record<string, string>): V1Pod[] {
    const entries = Object.entries(selector);
    if (!entries.length) return [];

    const matched: V1Pod[] = [];
    for (const pod of this.#pods.values()) {
      if (pod.metadata?.namespace !== namespace) continue;
      const phase = pod.status?.phase;
      if (phase === "Succeeded" || phase === "Failed") continue;
      const labels = pod.metadata?.labels;
      if (!labels) continue;
      if (entries.every(([k, v]) => labels[k] === v)) {
        matched.push(pod);
      }
    }
    return matched;
  }

  public getImagesForSelector(namespace: string, selector: Record<string, string>): ContainerImageInfo[] {
    const matched = this.getPodsBySelector(namespace, selector);
    if (!matched.length) return [];
    const ready = matched.filter(isPodReady);
    const source = ready.length ? ready : matched;
    return deduplicateImages(source.flatMap(extractPodImages));
  }

  public getImagesForService(namespace: string, serviceName: string): ContainerImageInfo[] {
    const service = this.#services.get(`${namespace}/${serviceName}`);
    const selector = service?.spec?.selector;
    if (!selector) return [];
    return this.getImagesForSelector(namespace, selector);
  }

  /**
   * Discover non-managed Ingress paths (e.g. Dozzle or other cluster apps) across watched namespaces,
   * enriched with container image names and versions resolved via Service selector -> Pods.
   */
  public getDiscoveredIngressServices(): DiscoveredIngressService[] {
    const discovered = new Map<string, DiscoveredIngressService>();

    for (const [resourceKey, ingress] of this.#allIngresses.entries()) {
      const slashIdx = resourceKey.indexOf("/");
      const namespace = ingress.metadata?.namespace ?? (slashIdx !== -1 ? resourceKey.slice(0, slashIdx) : "");
      const ingressName = ingress.metadata?.name ?? (slashIdx !== -1 ? resourceKey.slice(slashIdx + 1) : resourceKey);
      if (!namespace || !ingressName) continue;

      const managedServicePrefixes: string[] = [];
      for (const managed of this.ingresses.values()) {
        if (managed.namespace !== namespace) continue;
        for (const sub of managed.configs.values()) {
          managedServicePrefixes.push(`${sub.generateName}service-`);
        }
      }

      const tlsEntries = ingress.spec?.tls ?? [];
      for (const rule of ingress.spec?.rules ?? []) {
        const host = rule.host ?? "";
        const tls = tlsEntries.some((entry) => !entry.hosts?.length || (host !== "" && entry.hosts.includes(host)));

        for (const httpPath of rule.http?.paths ?? []) {
          const service = httpPath.backend?.service;
          const serviceName = service?.name;
          if (!serviceName) continue;

          // Exclude dyn-ingress self service and dynamically managed per-node services
          if (this.#selfServiceName && serviceName === this.#selfServiceName) continue;
          if (managedServicePrefixes.some((prefix) => serviceName.startsWith(prefix))) continue;

          const path = httpPath.path || "/";
          // Avoid self-looping root path on default virtual host
          if (!host && path === "/") continue;
          // Avoid duplicating configured dynamic route prefixes
          if (!host && this.prefixIndex.has(path)) continue;

          const dedupeKey = `${host}\0${path}`;
          const images = this.getImagesForService(namespace, serviceName);
          const existing = discovered.get(dedupeKey);
          if (existing) {
            existing.images = deduplicateImages([...existing.images, ...images]);
          } else {
            discovered.set(dedupeKey, {
              namespace,
              ingressName,
              host,
              path,
              pathType: httpPath.pathType,
              tls,
              serviceName,
              servicePort: service?.port?.number ?? service?.port?.name,
              images,
            });
          }
        }
      }
    }

    return [...discovered.values()].sort((a, b) => {
      const hostCmp = a.host.localeCompare(b.host);
      if (hostCmp !== 0) return hostCmp;
      return a.path.localeCompare(b.path);
    });
  }

  public watchPods(): void {
    console.log(`Start watching pods in namespaces ${[...this.#namespaces].join(", ")}`);
    for (const namespace of this.#namespaces) void this.watchPod(namespace);
  }

  /**
   * Tag pod with the configured node-name label.
   */
  public async ensurePodLabel(pod: V1Pod): Promise<IngressRouteSetConf[] | null> {
    const { metadata, spec } = pod;
    if (!spec || !metadata) return null;
    if (!metadata.labels) metadata.labels = {};

    const confs = this.visitPod(pod);
    if (!confs.length && !this.LABEL_ALL) return null;
    if (!metadata.name || !metadata.namespace || !spec.nodeName) return null;
    if (metadata.labels[this.LABEL_NODE_NAME] === spec.nodeName) return confs;

    const patch = [{ op: "add" as const, path: `/metadata/labels/${this.LABEL_NODE_NAME}`, value: spec.nodeName }];
    console.log(`Patching pod ${metadata.namespace}.${metadata.name} with label:${this.LABEL_NODE_NAME}=${spec.nodeName}`);
    await this.k8s.patchNamespacedPod(metadata.namespace, metadata.name, patch);
    return confs;
  }

  private async watchPod(namespace: string): Promise<void> {
    const url = `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods`;
    let errorCnt = 0;

    while (!this.#watchAbort.signal.aborted) {
      try {
        await this.k8s.watch<V1Pod>(
          url,
          (phase, pod) => {
            if (phase === "DELETED") {
              this.visitPod(pod, true, namespace);
            } else {
              if (pod.metadata && !pod.metadata.namespace) {
                pod.metadata.namespace = namespace;
              }
              // ensurePodLabel also invokes visitPod
              void this.ensurePodLabel(pod).catch((err: unknown) => {
                console.error(`Failed to ensure label on pod ${pod.metadata?.name ?? "unknown"}:`, err);
              });
            }
          },
          { signal: this.#watchAbort.signal },
        );
        errorCnt = 0;
      } catch (error: unknown) {
        if (this.#watchAbort.signal.aborted) return;
        await logWatchError(url, error, ++errorCnt);
      }
    }
  }

  public getSummary(): Record<string, string[]> {
    const result: Record<string, string[]> = {};
    for (const ent of this.ingresses.values()) {
      for (const [id, conf] of ent.configs.entries()) {
        result[`${ent.namespace}.${ent.ingressName}.${id}`] = conf.getNodeNames();
      }
    }
    return result;
  }

  /**
   * Build prefix map index.
   * Each route is indexed with and without a trailing slash.
   */
  public get prefixIndex(): Map<string, IngressRouteSetConf> {
    if (!this.#prefixIndex) {
      const map = new Map<string, IngressRouteSetConf>();
      for (const conf of this.ingresses.values()) {
        for (const sub of conf.configs.values()) {
          map.set(sub.prefixBase, sub);
          const withoutTrailingSlash = sub.prefixBase.replace(/\/$/, "");
          if (withoutTrailingSlash) {
            map.set(withoutTrailingSlash, sub);
          }
        }
      }
      this.#prefixIndex = map;
    }
    return this.#prefixIndex;
  }

  public getIngressConfigByPrefixBase(path: string): IngressRouteSetConf | undefined {
    return this.prefixIndex.get(path);
  }
}
