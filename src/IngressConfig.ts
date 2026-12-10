import type { V1Ingress, V1Pod } from "@kubernetes/client-node";
import { debounce } from "throttle-debounce";
import type { Config } from "./config";
import { IngressRouteSetConf } from "./IngressRouteSetConf";
import { logWatchError } from "./utils";

export class IngressConfig {
  public ingress: V1Ingress | null = null;
  // Previously pushed node signature
  public prevNode = "";
  public virtualHost = "";
  public readonly configs = new Map<number, IngressRouteSetConf>();
  public readonly change = debounce(500, () => {
    void this.updateIngress();
  });
  public lastUpdateIngressMessage = "";

  constructor(
    public readonly parent: Config,
    public readonly namespace: string,
    public readonly ingressName: string,
  ) {}

  public create(id: number): IngressRouteSetConf {
    let existing = this.configs.get(id);
    if (!existing) {
      existing = new IngressRouteSetConf(this);
      this.configs.set(id, existing);
    }
    return existing;
  }

  public validate(parent: string): void {
    for (const [id, ing] of this.configs.entries()) {
      ing.validate(`${parent}.${id}`);
      console.log(`"${parent}.${id}" routeSet is valid`);
    }
  }

  public visitPod(pod: V1Pod, removed?: boolean): IngressRouteSetConf[] {
    const routes: IngressRouteSetConf[] = [];
    for (const child of this.configs.values()) {
      const match = child.visitPod(pod, removed);
      if (match) routes.push(match);
    }
    return routes;
  }

  public async updateIngress(): Promise<void> {
    if (!this.ingress) return;
    const ingress = this.ingress;

    const signature: string[] = [];
    for (const sub of this.configs.values()) {
      for (const nodeName of sub.getNodeNames()) signature.push(nodeName);
      signature.push(";");
    }

    const newListTxt = signature.join(",");
    if (newListTxt === this.prevNode) return;
    this.prevNode = newListTxt;

    const routes: string[] = [];
    if (!ingress.spec) ingress.spec = {};
    const spec = ingress.spec;
    if (!spec.rules) spec.rules = [];
    const rules = spec.rules;
    if (!rules.length) {
      rules.push(this.virtualHost ? { host: this.virtualHost } : {});
    }

    const rule = rules.find((r) => (r.host ?? "") === this.virtualHost) ?? rules[0];
    if (!rule) return;

    if (!rule.http) rule.http = { paths: [] };
    const http = rule.http;
    let paths = http.paths;

    for (const sub of this.configs.values()) {
      // Drop old rules and rewrite them
      const servicePrefix = `${sub.generateName}service-`;
      paths = paths.filter((elm) => !elm.backend.service || !elm.backend.service.name.startsWith(servicePrefix));

      for (const node of sub.nodeList.values()) {
        const nodeName = node.nodeName;
        const path = sub.prefix.replace("NODENAME", nodeName);
        const name = `${servicePrefix}${nodeName}`;
        const pathType = "Prefix";
        routes.push(`- ${pathType}:${path} to ${name}:${sub.port}`);
        paths.push({
          path,
          pathType,
          backend: {
            service: {
              name,
              port: {
                number: Number(sub.port),
              },
            },
          },
        });
      }
    }

    // Add advertising roots
    if (this.parent.selfServiceName) {
      for (const sub of this.configs.values()) {
        const prefixBases = sub.prefixBase.length > 1
          ? [sub.prefixBase, sub.prefixBase.replace(/\/$/, "")]
          : [sub.prefixBase];

        for (const prefixBase of prefixBases) {
          paths = paths.filter((elm) => elm.path !== prefixBase);
          const name = this.parent.selfServiceName;
          const pathType = "Exact";
          routes.push(`- ${pathType}:${prefixBase} to ${name}:${this.parent.HTTP_PORT}`);
          paths.push({
            path: prefixBase,
            pathType,
            backend: {
              service: {
                name,
                port: {
                  number: Number(this.parent.HTTP_PORT),
                },
              },
            },
          });
        }
      }
    }

    http.paths = paths;
    delete ingress.status;
    if (ingress.metadata) {
      delete ingress.metadata.creationTimestamp;
      delete ingress.metadata.generation;
      delete ingress.metadata.managedFields;
      delete ingress.metadata.resourceVersion;
      delete ingress.metadata.uid;
    }

    try {
      const { httpStatusCode } = await this.parent.networkingV1Api.replaceNamespacedIngressWithHttpInfo({
        name: this.ingressName,
        namespace: this.namespace,
        body: ingress,
      });
      if (httpStatusCode !== 200) {
        console.log(`Update ingress ${this.namespace}.${this.ingressName} failed code: ${httpStatusCode}`);
      } else {
        const msg = `Update ingress ${this.namespace}.${this.ingressName} with ${routes.length} routes:\n${routes.join("\n")}`;
        if (msg !== this.lastUpdateIngressMessage) {
          console.log(msg);
          this.lastUpdateIngressMessage = msg;
        }
      }
    } catch (error: unknown) {
      await logWatchError(
        `PUT /apis/networking.k8s.io/v1/namespaces/${this.namespace}/ingresses/${this.ingressName}`,
        error,
        0,
      );
    }
  }
}
