import { K8sApiError } from "./k8s";

export const delay = (ms: number): Promise<void> => Bun.sleep(ms);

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
