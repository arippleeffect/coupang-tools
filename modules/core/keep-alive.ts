import { KEEP_ALIVE_MS } from "./wing-queue-config";

export type KeepAliveDeps = {
  subscribeWorkState: (fn: (hasWork: boolean) => void) => () => void;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  /** SW 유휴 타이머를 되돌리는 확장 API 호출 */
  ping: () => Promise<unknown>;
};

/**
 * 큐에 일이 남아 있는 동안 20초마다 ping 해서 SW 가 유휴 종료되지 않게 한다.
 * 숨긴 탭의 content 타이머가 늦춰져도 대기 중에 SW 가 꺼지지 않게 하려는 것이다.
 */
export function createKeepAlive({
  subscribeWorkState,
  setInterval,
  clearInterval,
  ping,
}: KeepAliveDeps): void {
  let handle: unknown = null;
  subscribeWorkState((hasWork) => {
    if (hasWork) {
      if (handle !== null) return;
      handle = setInterval(() => {
        ping().catch(() => {});
      }, KEEP_ALIVE_MS);
      return;
    }
    if (handle === null) return;
    clearInterval(handle);
    handle = null;
  });
}
