import { ApiException } from "@kubernetes/client-node";

export const delay = (ms: number): Promise<void> => Bun.sleep(ms);

export function getK8sErrorStatusCode(error: unknown): number | undefined {
  if (error instanceof ApiException) {
    return error.code;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
  ) {
    return error.statusCode;
  }
  return undefined;
}

export async function logWatchError(url: string, error: unknown, errorCnt: number): Promise<void> {
  const pause = Math.min(errorCnt * 6, 60);
  if (pause < 60 || errorCnt % 5 === 0) {
    if (error instanceof ApiException) {
      console.log(`Watch ${url} failed and returned: ${error.code}: ${error.message} (retries in ${pause} sec)`);
      console.log("Body:", error.body);
    } else if (error instanceof Error) {
      const statusCode = getK8sErrorStatusCode(error);
      const statusPrefix = statusCode !== undefined ? `${statusCode}: ` : "";
      console.log(`Watch ${url} failed and returned: ${statusPrefix}${error.message} (retries in ${pause} sec)`);
    } else {
      console.log(`Watch ${url} failed (retries in ${pause} sec)`, error);
    }
  }
  if (pause > 0) {
    await delay(pause * 1000);
  }
}
