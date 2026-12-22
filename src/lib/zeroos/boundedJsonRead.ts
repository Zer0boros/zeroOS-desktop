export type BoundedReadOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

type JsonReadResult<T> = {
  response: Response;
  body: T;
};

export async function boundedJsonRead<T>(
  url: string,
  init: RequestInit,
  options: BoundedReadOptions,
  label: string,
  requestFetch: typeof fetch = fetch,
): Promise<JsonReadResult<T>> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let removeAbortListener: (() => void) | undefined;

  const blockers: Promise<never>[] = [];
  if (options.timeoutMs !== undefined) {
    const timeoutMs = options.timeoutMs;
    blockers.push(new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error(`${label} did not complete within ${timeoutMs} ms.`));
      }, timeoutMs);
    }));
  }

  if (options.signal) {
    blockers.push(new Promise<never>((_resolve, reject) => {
      const onAbort = () => {
        controller.abort();
        reject(new DOMException(`${label} was cancelled.`, "AbortError"));
      };
      if (options.signal?.aborted) onAbort();
      else {
        options.signal?.addEventListener("abort", onAbort, { once: true });
        removeAbortListener = () => options.signal?.removeEventListener("abort", onAbort);
      }
    }));
  }

  const withinBoundary = <Value>(work: Promise<Value>) => Promise.race([work, ...blockers]);

  try {
    const response = await withinBoundary(requestFetch(url, { ...init, signal: controller.signal }));
    const body = await withinBoundary(response.json() as Promise<T>);
    return { response, body };
  } catch (error) {
    if (timedOut) throw new Error(`${label} did not complete within ${options.timeoutMs} ms.`);
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    removeAbortListener?.();
  }
}
