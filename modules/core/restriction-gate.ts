import type { SearchRestriction } from "@/modules/api/wing-restriction";

/** 쿠팡윙 검색을 보내기 전에 계정의 카탈로그 매칭 제한 여부를 묻는 관문. */
export type RestrictionGate = {
  /** 제한된 계정이면 true. 확인에 실패하면(로그인 없음·네트워크·값 없음) 막지 않고 false. */
  isRestricted(): Promise<boolean>;
};

/**
 * 확인 결과(제한·제한 아님)를 로그인 세션별로 ttlMs 동안 다시 쓴다.
 * 확인에 실패한 결과는 저장하지 않는다. 같은 세션의 확인이 진행 중이면 그 결과를 함께 기다린다.
 */
export function createRestrictionGate(deps: {
  check: () => Promise<SearchRestriction>;
  /** 쿠팡윙 로그인 세션 식별값(sxSessionId 쿠키). 계정을 바꾸면 달라진다. */
  getSessionKey: () => Promise<string | null | undefined>;
  now: () => number;
  ttlMs: number;
}): RestrictionGate {
  const { check, getSessionKey, now, ttlMs } = deps;
  let saved: { session: string; restricted: boolean; at: number } | null = null;
  const inFlight = new Map<string, Promise<SearchRestriction>>();

  const askOnce = (session: string) => {
    const running = inFlight.get(session);
    if (running) return running;
    const pending = check()
      .catch((): SearchRestriction => "UNKNOWN")
      .finally(() => inFlight.delete(session));
    inFlight.set(session, pending);
    return pending;
  };

  return {
    async isRestricted() {
      let session: string | null | undefined;
      try {
        session = await getSessionKey();
      } catch {
        return false;
      }
      if (!session) return false;

      if (saved && saved.session === session && now() - saved.at < ttlMs) {
        return saved.restricted;
      }

      const answer = await askOnce(session);
      if (answer === "UNKNOWN") return false;
      const restricted = answer === "RESTRICTED";
      saved = { session, restricted, at: now() };
      return restricted;
    },
  };
}
