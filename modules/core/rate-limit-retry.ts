/**
 * HTTP 429(RATE_LIMITED) 응답에 대해 content(page) 주도로 재시도하는 헬퍼.
 * MV3 service worker 는 장시간 대기 중 유휴 종료될 수 있어 background 는 대기하지
 * 않고, 재시도 루프·지연 대기는 page 쪽(setTimeout 안전)에서 수행한다.
 *
 * - fn 성공 시 결과를 그대로 반환한다.
 * - 실패 에러의 code 가 "RATE_LIMITED" 이고 재시도 여유가 있으면
 *   onAttempt(nextAttempt) 호출 → delayMs 대기 → 재시도한다. (nextAttempt 는 1..maxRetries)
 * - code 가 "RATE_LIMITED" 가 아닌 에러는 즉시 rethrow 한다(재시도 안 함).
 * - maxRetries 를 모두 소진해도 RATE_LIMITED 면 마지막 에러를 rethrow 한다.
 */
export interface RetryOnRateLimitOptions {
  maxRetries?: number;
  delayMs?: number;
  onAttempt?: (attempt: number) => void;
}

// 429 재시도 최대 횟수. 로딩 "재시도 중 (n/N)" 표기의 N 도 이 값을 공유해
// 헬퍼와 UI 라벨이 어긋나지 않게 한다.
export const RATE_LIMIT_MAX_RETRIES = 10;

const RATE_LIMITED_CODE = "RATE_LIMITED";

export async function retryOnRateLimit<T>(
  fn: () => Promise<T>,
  opts?: RetryOnRateLimitOptions,
): Promise<T> {
  const maxRetries = opts?.maxRetries ?? RATE_LIMIT_MAX_RETRIES;
  const delayMs = opts?.delayMs ?? 10000;

  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err: any) {
      const isRateLimited = err?.code === RATE_LIMITED_CODE;
      if (!isRateLimited || attempt >= maxRetries) {
        throw err;
      }
      attempt += 1;
      opts?.onAttempt?.(attempt);
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
