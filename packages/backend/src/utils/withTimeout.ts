/**
 * Resolve `promise`, or `fallback` if it has not settled within `ms`.
 *
 * The slow promise is not cancelled — it keeps running and its result is
 * discarded — so use it for bounding how long a caller WAITS on optional work,
 * not for releasing a resource. A rejection of `promise` before the deadline
 * still rejects.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
