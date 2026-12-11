import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

export type V1ObjectMeta = {
  name?: string;
  namespace?: string;
  generateName?: string;
  labels?: Record<string, string>;
  creationTimestamp?: string;
  generation?: number;
  managedFields?: unknown;
  resourceVersion?: string;
  uid?: string;
};

export type V1PodCondition = {
  type: string;
  status: string;
};

export type V1Container = {
  name?: string;
  image?: string;
};

export type V1ContainerStatus = {
  name?: string;
  image?: string;
  imageID?: string;
  ready?: boolean;
};

export type V1Pod = {
  apiVersion?: string;
  kind?: string;
  metadata?: V1ObjectMeta;
  spec?: {
    nodeName?: string;
    containers?: V1Container[];
  };
  status?: {
    phase?: string;
    conditions?: V1PodCondition[];
    containerStatuses?: V1ContainerStatus[];
  };
};

export type V1ServicePort = {
  protocol?: string;
  port: number;
  targetPort?: number | string;
};

export type V1Service = {
  apiVersion?: string;
  kind?: string;
  metadata?: V1ObjectMeta;
  spec?: {
    selector?: Record<string, string>;
    ports?: V1ServicePort[];
  };
};

export type V1IngressServiceBackend = {
  name: string;
  port?: {
    number?: number;
    name?: string;
  };
};

export type V1HTTPIngressPath = {
  path?: string;
  pathType: string;
  backend: {
    service?: V1IngressServiceBackend;
  };
};

export type V1IngressRule = {
  host?: string;
  http?: {
    paths: V1HTTPIngressPath[];
  };
};

export type V1IngressTLS = {
  hosts?: string[];
  secretName?: string;
};

export type V1Ingress = {
  apiVersion?: string;
  kind?: string;
  metadata?: V1ObjectMeta;
  spec?: {
    ingressClassName?: string;
    tls?: V1IngressTLS[];
    rules?: V1IngressRule[];
  };
  status?: unknown;
};

export type JsonPatchOp = {
  op: "add" | "remove" | "replace";
  path: string;
  value?: unknown;
};

export type K8sWatchEvent<T> = {
  type: string;
  object: T;
};

export class K8sApiError extends Error {
  public readonly statusCode: number;
  public readonly body: unknown;

  constructor(statusCode: number, message: string, body: unknown) {
    super(message);
    this.name = "K8sApiError";
    this.statusCode = statusCode;
    this.body = body;
  }
}

export type K8sClientOptions = {
  server: string;
  token?: string;
  tokenFile?: string;
  username?: string;
  password?: string;
  ca?: string;
  cert?: string;
  key?: string;
  skipTLSVerify?: boolean;
};

type RawKubeConfig = {
  "current-context"?: string;
  clusters?: Array<{
    name?: string;
    cluster?: {
      server?: string;
      "certificate-authority"?: string;
      "certificate-authority-data"?: string;
      "insecure-skip-tls-verify"?: boolean;
    };
  }>;
  contexts?: Array<{
    name?: string;
    context?: {
      cluster?: string;
      user?: string;
    };
  }>;
  users?: Array<{
    name?: string;
    user?: {
      token?: string;
      tokenFile?: string;
      username?: string;
      password?: string;
      "client-certificate"?: string;
      "client-certificate-data"?: string;
      "client-key"?: string;
      "client-key-data"?: string;
    };
  }>;
};

const SERVICE_ACCOUNT_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";
const SERVICE_ACCOUNT_TOKEN_PATH = join(SERVICE_ACCOUNT_DIR, "token");
const SERVICE_ACCOUNT_CA_PATH = join(SERVICE_ACCOUNT_DIR, "ca.crt");

function decodeBase64(data: string): string {
  return Buffer.from(data, "base64").toString("utf8");
}

function resolveMaybeRelative(baseDir: string, filePath: string): string {
  return isAbsolute(filePath) ? filePath : resolve(baseDir, filePath);
}

function readDataOrFile(baseDir: string, data?: string, filePath?: string): string | undefined {
  if (data) return decodeBase64(data);
  if (filePath) return readFileSync(resolveMaybeRelative(baseDir, filePath), "utf8");
  return undefined;
}

export function loadKubeConfigFile(filePath: string): K8sClientOptions {
  const raw = Bun.YAML.parse(readFileSync(filePath, "utf8")) as RawKubeConfig | null;
  if (!raw || typeof raw !== "object") {
    throw new Error(`Invalid kubeconfig file: ${filePath}`);
  }

  const baseDir = dirname(filePath);
  const contexts = raw.contexts ?? [];
  const currentName = raw["current-context"];
  const contextEntry =
    (currentName ? contexts.find((c) => c.name === currentName) : undefined) ?? contexts[0];

  const clusterName = contextEntry?.context?.cluster;
  const userName = contextEntry?.context?.user;

  const cluster = (raw.clusters ?? []).find((c) => c.name === clusterName)?.cluster;
  if (!cluster?.server) {
    throw new Error(`No active cluster server found in kubeconfig: ${filePath}`);
  }

  const user = (raw.users ?? []).find((u) => u.name === userName)?.user;

  return {
    server: cluster.server,
    ca: readDataOrFile(baseDir, cluster["certificate-authority-data"], cluster["certificate-authority"]),
    skipTLSVerify: cluster["insecure-skip-tls-verify"],
    token: user?.token,
    tokenFile: user?.tokenFile ? resolveMaybeRelative(baseDir, user.tokenFile) : undefined,
    username: user?.username,
    password: user?.password,
    cert: readDataOrFile(baseDir, user?.["client-certificate-data"], user?.["client-certificate"]),
    key: readDataOrFile(baseDir, user?.["client-key-data"], user?.["client-key"]),
  };
}

export function loadInClusterConfig(env: Record<string, string | undefined> = Bun.env): K8sClientOptions {
  const host = env["KUBERNETES_SERVICE_HOST"];
  const port = env["KUBERNETES_SERVICE_PORT"];
  if (!host || !port) {
    throw new Error("KUBERNETES_SERVICE_HOST and KUBERNETES_SERVICE_PORT must be set for in-cluster config");
  }

  const formattedHost = host.includes(":") ? `[${host}]` : host;
  const ca = existsSync(SERVICE_ACCOUNT_CA_PATH)
    ? readFileSync(SERVICE_ACCOUNT_CA_PATH, "utf8")
    : undefined;

  return {
    server: `https://${formattedHost}:${port}`,
    tokenFile: SERVICE_ACCOUNT_TOKEN_PATH,
    ca,
  };
}

export function loadDefaultK8sOptions(env: Record<string, string | undefined> = Bun.env): K8sClientOptions {
  const kubeconfigEnv = env["KUBECONFIG"];
  if (kubeconfigEnv) {
    for (const entry of kubeconfigEnv.split(delimiter).filter(Boolean)) {
      if (existsSync(entry)) {
        return loadKubeConfigFile(entry);
      }
    }
  }

  const defaultConfigPath = join(homedir(), ".kube", "config");
  if (existsSync(defaultConfigPath)) {
    return loadKubeConfigFile(defaultConfigPath);
  }

  if (existsSync(SERVICE_ACCOUNT_TOKEN_PATH)) {
    return loadInClusterConfig(env);
  }

  throw new Error(
    "Unable to load Kubernetes configuration: neither KUBECONFIG, ~/.kube/config, nor in-cluster service account was found",
  );
}

export class K8sClient {
  private readonly server: string;
  private readonly options: K8sClientOptions;

  constructor(options: K8sClientOptions) {
    this.options = options;
    this.server = options.server.replace(/\/+$/, "");
  }

  public static fromDefault(env: Record<string, string | undefined> = Bun.env): K8sClient {
    return new K8sClient(loadDefaultK8sOptions(env));
  }

  private getAuthHeader(): string | undefined {
    if (this.options.tokenFile && existsSync(this.options.tokenFile)) {
      const token = readFileSync(this.options.tokenFile, "utf8").trim();
      if (token) return `Bearer ${token}`;
    }
    if (this.options.token) {
      return `Bearer ${this.options.token}`;
    }
    if (this.options.username !== undefined && this.options.password !== undefined) {
      const encoded = Buffer.from(`${this.options.username}:${this.options.password}`).toString("base64");
      return `Basic ${encoded}`;
    }
    return undefined;
  }

  private buildTlsOptions(): Bun.TLSOptions | undefined {
    const { ca, cert, key, skipTLSVerify } = this.options;
    if (!ca && !cert && !key && !skipTLSVerify) return undefined;
    const tls: Bun.TLSOptions = {};
    if (ca) tls.ca = ca;
    if (cert) tls.cert = cert;
    if (key) tls.key = key;
    if (skipTLSVerify) tls.rejectUnauthorized = false;
    return tls;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    contentType = "application/json",
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    const auth = this.getAuthHeader();
    if (auth) headers["Authorization"] = auth;
    if (body !== undefined) headers["Content-Type"] = contentType;

    const tls = this.buildTlsOptions();
    const response = await fetch(`${this.server}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      ...(tls ? { tls } : {}),
    });

    const text = await response.text();
    let parsed: unknown = text;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        // leave as raw text
      }
    }

    if (!response.ok) {
      const apiMessage =
        typeof parsed === "object" &&
        parsed !== null &&
        "message" in parsed &&
        typeof parsed.message === "string"
          ? parsed.message
          : response.statusText || `HTTP ${response.status}`;
      throw new K8sApiError(response.status, apiMessage, parsed);
    }

    return parsed as T;
  }

  public createNamespacedService(namespace: string, body: V1Service): Promise<V1Service> {
    return this.request<V1Service>(
      "POST",
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/services`,
      body,
    );
  }

  public replaceNamespacedService(namespace: string, name: string, body: V1Service): Promise<V1Service> {
    return this.request<V1Service>(
      "PUT",
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(name)}`,
      body,
    );
  }

  public async deleteNamespacedService(namespace: string, name: string): Promise<void> {
    await this.request<unknown>(
      "DELETE",
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(name)}`,
    );
  }

  public patchNamespacedPod(namespace: string, name: string, patch: JsonPatchOp[]): Promise<V1Pod> {
    return this.request<V1Pod>(
      "PATCH",
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}`,
      patch,
      "application/json-patch+json",
    );
  }

  public replaceNamespacedIngress(namespace: string, name: string, body: V1Ingress): Promise<V1Ingress> {
    return this.request<V1Ingress>(
      "PUT",
      `/apis/networking.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/ingresses/${encodeURIComponent(name)}`,
      body,
    );
  }

  public async watch<T>(
    path: string,
    onEvent: (phase: string, obj: T) => void,
    options?: { timeoutSeconds?: number; signal?: AbortSignal },
  ): Promise<void> {
    const url = new URL(`${this.server}${path}`);
    url.searchParams.set("watch", "true");
    const timeoutSeconds = options?.timeoutSeconds ?? 300;
    if (timeoutSeconds > 0) {
      url.searchParams.set("timeoutSeconds", String(timeoutSeconds));
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    const auth = this.getAuthHeader();
    if (auth) headers["Authorization"] = auth;

    const controller = new AbortController();
    const externalSignal = options?.signal;
    const onExternalAbort = (): void => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    // Client-side inactivity safeguard slightly above server timeoutSeconds
    const inactivityMs = (timeoutSeconds + 30) * 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const resetTimer = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        controller.abort(new Error("Watch stream timed out"));
      }, inactivityMs);
      timer.unref();
    };

    try {
      resetTimer();
      const tls = this.buildTlsOptions();
      const response = await fetch(url, {
        method: "GET",
        headers,
        signal: controller.signal,
        ...(tls ? { tls } : {}),
      });

      if (!response.ok) {
        const text = await response.text();
        let parsed: unknown = text;
        if (text) {
          try {
            parsed = JSON.parse(text);
          } catch {
            // keep text
          }
        }
        throw new K8sApiError(response.status, response.statusText || `HTTP ${response.status}`, parsed);
      }

      if (!response.body) return;

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        resetTimer();
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line) {
            try {
              const event = JSON.parse(line) as K8sWatchEvent<T>;
              if (event.type && event.object !== undefined) {
                onEvent(event.type, event.object);
              }
            } catch {
              // ignore malformed watch frames
            }
          }
          newlineIdx = buffer.indexOf("\n");
        }
      }

      const trailing = (buffer + decoder.decode()).trim();
      if (trailing) {
        try {
          const event = JSON.parse(trailing) as K8sWatchEvent<T>;
          if (event.type && event.object !== undefined) {
            onEvent(event.type, event.object);
          }
        } catch {
          // ignore trailing incomplete frame
        }
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }
}
