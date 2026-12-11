import type { IngressConfig } from "./IngressConfig";
import { K8sApiError, type K8sClient, type V1Pod, type V1Service } from "./k8s";
import {
  type ContainerImageInfo,
  deduplicateImages,
  extractPodImages,
  getK8sErrorStatusCode,
  isPodReady,
} from "./utils";

export type PodData = {
  nodeName: string;
  images?: ContainerImageInfo[];
};

export type NodeEntry = {
  nodeName: string;
  images: ContainerImageInfo[];
};

type PodName = string;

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

  public getNodeEntries(): NodeEntry[] {
    const byNode = new Map<string, ContainerImageInfo[]>();
    for (const entry of this.nodeList.values()) {
      const existing = byNode.get(entry.nodeName);
      const entryImages = entry.images ?? [];
      if (existing) {
        existing.push(...entryImages);
      } else {
        byNode.set(entry.nodeName, [...entryImages]);
      }
    }
    return [...byNode.entries()].map(([nodeName, images]) => ({
      nodeName,
      images: deduplicateImages(images),
    }));
  }

  public getImages(): ContainerImageInfo[] {
    const fromNodes = deduplicateImages(
      [...this.nodeList.values()].flatMap((entry) => entry.images ?? []),
    );
    if (fromNodes.length) return fromNodes;
    if (this.selectorKey && this.selectorValue) {
      return this.parent.parent.getImagesForSelector(this.namespace, {
        [this.selectorKey]: this.selectorValue,
      });
    }
    return [];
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

  private get k8s(): K8sClient {
    return this.parent.parent.k8s;
  }

  public visitPod(pod: V1Pod, removed?: boolean): IngressRouteSetConf | null {
    const { metadata, spec } = pod;
    if (!metadata?.name || !spec) return null;
    if (metadata.generateName !== this.generateName) return null;

    if (removed) {
      this.nodeList.delete(metadata.name);
      void this.delPodService(pod);
    } else if (isPodReady(pod)) {
      this.nodeList.set(metadata.name, {
        nodeName: spec.nodeName || "---",
        images: extractPodImages(pod),
      });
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
      await this.k8s.deleteNamespacedService(this.namespace, name);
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
      await this.k8s.createNamespacedService(this.namespace, body);
    } catch (error: unknown) {
      if (error instanceof K8sApiError) {
        if (error.statusCode === 409) {
          return;
        }
        console.log(`Create Namespaced Service ${this.namespace}:${serviceName} failed with ErrorCode:${error.statusCode}`);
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
