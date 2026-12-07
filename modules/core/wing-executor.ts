import type { WingExecutor } from "./wing-queue";
import type { SessionBudget } from "./session-budget";
import { timeoutFailure, wingFailure, WING_MESSAGES } from "./wing-queue-types";

/**
 * 큐가 부르는 쿠팡윙 검색 실행기. 검색을 보내기 전에 카탈로그 매칭 제한을 확인한다.
 * 상세 자동 조회 · 재시도 버튼 · 목록 지표보기가 모두 큐를 거치므로 이 한 곳에서 막힌다.
 * 확인 결과는 관문이 세션별로 10분 다시 쓰므로, 큐에 여러 건이 들어와도 확인 요청은 한 번이다.
 * 제한이면 검색도, 세션 요청 한도도 쓰지 않는다.
 */
export function createGatedWingExecutor(deps: {
  isRestricted: () => Promise<boolean>;
  budget: Pick<SessionBudget, "take" | "drain">;
  search: WingExecutor;
}): WingExecutor {
  const { isRestricted, budget, search } = deps;
  return async (key, signal) => {
    if (await isRestricted()) {
      return {
        kind: "error",
        failure: wingFailure("SEARCH_RESTRICTED", WING_MESSAGES.SEARCH_RESTRICTED),
      };
    }
    // 확인을 기다리는 사이 큐가 끊었으면 검색을 보내지 않는다.
    if (signal.aborted) return { kind: "error", failure: timeoutFailure() };

    budget.take();
    const outcome = await search(key, signal);
    if (outcome.kind === "blocked") budget.drain();
    return outcome;
  };
}
