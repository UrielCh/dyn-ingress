import {
  ApiException,
  CoreV1Api,
  KubeConfig,
  NetworkingV1Api,
  PatchStrategy,
  Watch,
  setHeaderOptions,
  type V1Ingress,
  type V1Pod,
  type V1Service,
} from "@kubernetes/client-node";
import { IngressConfig } from "./IngressConfig";
import type { IngressRouteSetConf } from "./IngressRouteSetConf";
import { logWatchError } from "./utils";

export class Config {
  public readonly LABEL_NODE_NAME: string;
  public readonly SELF_SELECTOR: string;
  public readonly networkingV1Api: NetworkingV1Api;
  public readonly coreV1Api: CoreV1Api;
  /**
   * If set, adds the node name label to all pods in the watched namespaces.
   */
  public readonly LABEL_ALL: boolean;
  public readonly HTTP_PORT: number;
  public readonly ingresses = new Map<string, IngressConfig>();

  #selfServiceName = "";
  #namespaces = new Set<string>();
  #prefixIndex?: Map<string, IngressRouteSetConf>;

  constructor(
    private readonly kubeConfig: KubeConfig,
    env: Record<string, string | undefined> = Bun.env,
  ) {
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
    this.coreV1Api = this.kubeConfig.makeApiClient(CoreV1Api);
    this.networkingV1Api = this.kubeConfig.makeApiClient(NetworkingV1Api);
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
        await this.coreV1Api.createNamespacedService({ namespace, body });
      } catch (error: unknown) {
        if (error instanceof ApiException && error.code === 409) {
          try {
            await this.coreV1Api.replaceNamespacedService({
              name: this.#selfServiceName,
              namespace,
              body,
            });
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

  public watchIngresses(): void {
    if (!this.ingresses.size) {
      console.log("ingresses feature not configured");
      return;
    }
    console.log(`Start watching ingress in namespaces ${JSON.stringify([...this.#namespaces].join(", "))}`);
    for (const namespace of this.#namespaces) void this.watchIngress(namespace);
  }

  private async watchIngress(namespace: string): Promise<never> {
    const watch = new Watch(this.kubeConfig);
    const url = `/apis/networking.k8s.io/v1/namespaces/${namespace}/ingresses`;
    let errorCnt = 0;

    for (;;) {
      try {
        const watching = new Promise<void>((resolve, reject) => {
          watch
            .watch(
              url,
              {},
              (_phase: string, ingress: V1Ingress) => {
                const ingressName = ingress.metadata?.name;
                if (!ingressName) return;
                const ingressKey = `${namespace}.${ingressName}`;
                const ingressData = this.ingresses.get(ingressKey);
                if (!ingressData) return;
                if (!ingressData.ingress) console.log(`Attach to ingress "${ingressKey}"`);
                ingressData.ingress = ingress;
              },
              (err: unknown) => {
                if (err) {
                  reject(err);
                } else {
                  resolve();
                }
              },
            )
            .catch(reject);
        });
        await watching;
        errorCnt = 0;
      } catch (error: unknown) {
        await logWatchError(url, error, ++errorCnt);
      }
    }
  }

  // Pod watch section

  public visitPod(pod: V1Pod, removed?: boolean): IngressRouteSetConf[] {
    const routes: IngressRouteSetConf[] = [];
    for (const child of this.ingresses.values()) {
      const matched = child.visitPod(pod, removed);
      if (matched.length) routes.push(...matched);
    }
    return routes;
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

    const body = [{ op: "add", path: `/metadata/labels/${this.LABEL_NODE_NAME}`, value: spec.nodeName }];
    console.log(`Patching pod ${metadata.namespace}.${metadata.name} with label:${this.LABEL_NODE_NAME}=${spec.nodeName}`);
    await this.coreV1Api.patchNamespacedPod(
      {
        name: metadata.name,
        namespace: metadata.namespace,
        body,
      },
      setHeaderOptions("Content-Type", PatchStrategy.JsonPatch),
    );
    return confs;
  }

  private async watchPod(namespace: string): Promise<never> {
    const watch = new Watch(this.kubeConfig);
    const url = `/api/v1/namespaces/${namespace}/pods`;
    let errorCnt = 0;

    for (;;) {
      try {
        const watching = new Promise<void>((resolve, reject) => {
          watch
            .watch(
              url,
              {},
              (phase: string, pod: V1Pod) => {
                if (phase === "DELETED") {
                  this.visitPod(pod, true);
                } else {
                  // ensurePodLabel also invokes visitPod
                  void this.ensurePodLabel(pod).catch((err: unknown) => {
                    console.error(`Failed to ensure label on pod ${pod.metadata?.name ?? "unknown"}:`, err);
                  });
                }
              },
              (err: unknown) => {
                if (err) {
                  reject(err);
                } else {
                  resolve();
                }
              },
            )
            .catch(reject);
        });
        await watching;
        errorCnt = 0;
      } catch (error: unknown) {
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
