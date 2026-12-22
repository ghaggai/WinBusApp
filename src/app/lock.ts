/** One queue for all writes, so two actions never share a database transaction. */
let tail: Promise<unknown> = Promise.resolve();

export function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = tail.then(fn, fn);
  tail = next.catch(() => undefined);
  return next;
}

/** Screens that leave the app briefly (camera, share sheet) should not trigger the PIN lock. */
let awayAllowedUntil = 0;
export function allowAway(ms = 5 * 60_000): void {
  awayAllowedUntil = Date.now() + ms;
}
export function awayIsAllowed(): boolean {
  return Date.now() < awayAllowedUntil;
}
export function clearAway(): void {
  awayAllowedUntil = 0;
}
