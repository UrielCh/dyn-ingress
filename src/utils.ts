import { K8sApiError, type V1Pod } from "./k8s";

export type ContainerImageInfo = {
  name: string;
  version?: string;
  raw: string;
};

export const delay = (ms: number): Promise<void> => Bun.sleep(ms);

export function isPodReady(pod: V1Pod): boolean {
  const readyCondition = pod.status?.conditions?.find((cond) => cond.type === "Ready");
  return readyCondition !== undefined && readyCondition.status !== "False";
}

/**
 * Split a container image reference into image name and version (tag or short digest).
 * Examples:
 * - "amir20/dozzle:latest" -> { name: "amir20/dozzle", version: "latest" }
 * - "registry:5000/org/app:1.2.3" -> { name: "registry:5000/org/app", version: "1.2.3" }
 * - "org/app@sha256:abcdef0123456789..." -> { name: "org/app", version: "sha256:abcdef012345" }
 */
export function parseContainerImage(image: string, fallbackVersion?: string): ContainerImageInfo {
  const raw = image.trim();
  const atIdx = raw.indexOf("@");
  const withoutDigest = atIdx === -1 ? raw : raw.slice(0, atIdx);
  const digest = atIdx === -1 ? "" : raw.slice(atIdx + 1);

  const lastSlash = withoutDigest.lastIndexOf("/");
  const lastColon = withoutDigest.lastIndexOf(":");

  let name = withoutDigest;
  let version: string | undefined;

  if (lastColon > lastSlash) {
    name = withoutDigest.slice(0, lastColon);
    const tag = withoutDigest.slice(lastColon + 1);
    if (tag) {
      version = tag;
    }
  }

  if (!version && digest) {
    const colonIdx = digest.indexOf(":");
    if (colonIdx !== -1) {
      const algo = digest.slice(0, colonIdx);
      const hash = digest.slice(colonIdx + 1);
      version = `${algo}:${hash.slice(0, 12)}`;
    } else {
      version = digest.slice(0, 12);
    }
  }

  if (!version && fallbackVersion) {
    version = fallbackVersion;
  }

  return version ? { name, version, raw } : { name, raw };
}

export function deduplicateImages(images: ContainerImageInfo[]): ContainerImageInfo[] {
  const seen = new Set<string>();
  const result: ContainerImageInfo[] = [];
  for (const img of images) {
    const key = `${img.name}\0${img.version ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(img);
  }
  return result;
}

export function extractPodImages(pod: V1Pod): ContainerImageInfo[] {
  const fallbackVersion = pod.metadata?.labels?.["app.kubernetes.io/version"];
  const rawImages: string[] = [];

  for (const container of pod.spec?.containers ?? []) {
    if (container.image) {
      rawImages.push(container.image);
    }
  }

  if (!rawImages.length) {
    for (const status of pod.status?.containerStatuses ?? []) {
      if (status.image) {
        rawImages.push(status.image);
      }
    }
  }

  return deduplicateImages(rawImages.map((img) => parseContainerImage(img, fallbackVersion)));
}

export function getK8sErrorStatusCode(error: unknown): number | undefined {
  if (error instanceof K8sApiError) {
    return error.statusCode;
  }
  return undefined;
}

export async function logWatchError(url: string, error: unknown, errorCnt: number): Promise<void> {
  const pause = Math.min(errorCnt * 6, 60);
  if (pause < 60 || errorCnt % 5 === 0) {
    if (error instanceof K8sApiError) {
      console.log(`Watch ${url} failed and returned: ${error.statusCode}: ${error.message} (retries in ${pause} sec)`);
      console.log("Body:", error.body);
    } else if (error instanceof Error) {
      console.log(`Watch ${url} failed and returned: ${error.message} (retries in ${pause} sec)`);
    } else {
      console.log(`Watch ${url} failed (retries in ${pause} sec)`, error);
    }
  }
  if (pause > 0) {
    await delay(pause * 1000);
  }
}
