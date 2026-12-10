import { ApiException, type CoreV1Api, type V1Pod, type V1Service } from "@kubernetes/client-node";
import type { IngressConfig } from "./IngressConfig";
import { getK8sErrorStatusCode } from "./utils";

type PodData = {
  nodeName: string;
};

type PodName = string;

function isPodValid(pod: V1Pod): boolean {
  const readyCondition = pod.status?.conditions?.find((cond) => cond.type === "Ready");
  return readyCondition !== undefined && readyCondition.status !== "False";
}

export class IngressRouteSetConf {
  public name = "";
  public selectorKey = "";
  public selectorValue = "";
  public prefix = "/NODENAME";
  public prefixBase = "/";
  public port = 0;
  public targetPort = 0;
  public generateName = "-";

  // Live map of pod name to node metadata
  public readonly nodeList = new Map<PodName, PodData>();

  constructor(private readonly parent: IngressConfig) {}

  public get namespace(): string {
    return this.parent.namespace;
  }

  public getNodeNames(): string[] {
    return [...this.nodeList.values()].map((entry) => entry.nodeName);
  }

  public set(key: string, value = ""): void {
    switch (key) {
      case "name":
        this.name = value;
        this.generateName = `${value}-`;
        break;
      case "selector": {
        const idx = value.indexOf("=");
        if (idx === -1) {
          throw new Error(`invalid selector value "${value}", selector must contain an =`);
        }
        this.selectorKey = value.substring(0, idx);
        this.selectorValue = value.substring(idx + 1);
        break;
      }
      case "prefix":
        this.prefix = value;
        this.prefixBase = this.prefix.replace("NODENAME", "");
        break;
      case "port":
        this.port = Number(value);
        break;
      case "targetPort":
        this.targetPort = Number(value);
        break;
    }
  }

  private get coreV1Api(): CoreV1Api {
    return this.parent.parent.coreV1Api;
  }

  public visitPod(pod: V1Pod, removed?: boolean): IngressRouteSetConf | null {
    const { metadata, spec } = pod;
    if (!metadata?.name || !spec) return null;
    if (metadata.generateName !== this.generateName) return null;

    if (removed) {
      this.nodeList.delete(metadata.name);
      void this.delPodService(pod);
    } else if (isPodValid(pod)) {
      this.nodeList.set(metadata.name, { nodeName: spec.nodeName || "---" });
      void this.addPodService(pod);
    } else {
      // Pod not ready yet
      this.nodeList.delete(metadata.name);
    }

    this.parent.change();
    return this;
  }

  private async delPodService(pod: V1Pod): Promise<void> {
    const nodeName = pod.spec?.nodeName ?? "";
    const name = `${this.generateName}service-${nodeName}`;
    try {
      await this.coreV1Api.deleteNamespacedService({ name, namespace: this.namespace });
    } catch (error: unknown) {
      if (getK8sErrorStatusCode(error) !== 404) {
        console.log(`Delete Namespaced Service ${this.namespace}:${name} failed`, error);
      }
    }
  }

  public async addPodService(pod: V1Pod): Promise<void> {
    const nodeName = pod.spec?.nodeName ?? "";
    const serviceName = `${this.generateName}service-${nodeName}`;
    const body: V1Service = {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: serviceName },
      spec: {
        selector: {
          [this.selectorKey]: this.selectorValue,
          [this.parent.parent.LABEL_NODE_NAME]: nodeName,
        },
        ports: [{ protocol: "TCP", port: this.port, targetPort: this.targetPort }],
      },
    };
    try {
      await this.coreV1Api.createNamespacedService({ namespace: this.namespace, body });
    } catch (error: unknown) {
      if (error instanceof ApiException) {
        if (error.code === 409) {
          return;
        }
        console.log(`Create Namespaced Service ${this.namespace}:${serviceName} failed with ErrorCode:${error.code}`);
        console.log("Body:", error.body);
      } else {
        console.log(`Create Namespaced Service ${this.namespace}:${serviceName} failed`, error);
      }
    }
  }

  public validate(parent: string): void {
    if (!this.name) {
      throw new Error(`missing env key: ${parent}.name`);
    }
    if (!this.selectorKey || !this.selectorValue) {
      throw new Error(`missing env key: ${parent}.selector`);
    }
    if (!this.prefix.startsWith("/")) {
      throw new Error(`invalid env value for ${parent}.prefix, should start with a /`);
    }
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) {
      throw new Error(`Invalid env ${parent}.port must be a valid port [1-65535]`);
    }
    if (this.targetPort) {
      if (!Number.isInteger(this.targetPort) || this.targetPort < 1 || this.targetPort > 65535) {
        throw new Error(`Invalid env ${parent}.targetPort must be a valid port [1-65535]`);
      }
    } else {
      this.targetPort = this.port;
    }
  }
}
