/**
 * 쿠팡윙 세션(로그인) 단위 요청 한도 — 최근 windowMs 동안 보낸 건수.
 * 실측(2026-12-02): 세션마다 짧은 시간에 20건을 보내면 21번째부터 프록시를 바꿔도 429 이고,
 * 1분 20건을 고르게 보낸 3분 동안은 한 번도 막히지 않았다. 몰아 보내는 동안 한도가 늘지 않으므로
 * 토큰 버킷(충전) 대신 「최근 60초 건수」로 센다. 큐가 nextAvailableAt() 까지 기다린다.
 * 서비스 워커가 다시 뜨면 0건부터 센다(직전 사용량을 모른다 — 그때 429 가 나면 drain 으로 맞춘다).
 */
export type SessionBudget = {
  /** 요청 하나를 보낼 때 센다. */
  take(): void;
  /** 다음 요청을 보낼 수 있는 가장 이른 시각. 지금 보낼 수 있으면 지금 이하. */
  nextAvailableAt(): number;
  /** 서버가 막았다(429) — cooldownMs 동안 보내지 않게 한다. */
  drain(): void;
};

export function createSessionBudget(deps: {
  limit: number;
  windowMs: number;
  cooldownMs: number;
  now: () => number;
}): SessionBudget {
  const { limit, windowMs, cooldownMs, now } = deps;
  const sentAt: number[] = [];
  let blockedUntil = 0;

  const prune = (t: number) => {
    while (sentAt.length > 0 && sentAt[0] <= t - windowMs) sentAt.shift();
  };

  return {
    take() {
      const t = now();
      prune(t);
      sentAt.push(t);
    },
    nextAvailableAt() {
      const t = now();
      prune(t);
      const windowAt = sentAt.length < limit ? t : sentAt[sentAt.length - limit] + windowMs;
      return Math.max(windowAt, blockedUntil);
    },
    drain() {
      blockedUntil = now() + cooldownMs;
    },
  };
}
