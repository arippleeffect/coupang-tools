import type { WingExecutor } from "./wing-queue";
import type { SessionBudget } from "./session-budget";

/**
 * 큐가 부르는 쿠팡윙 검색 실행기. 검색마다 세션 요청 한도를 하나 쓰고,
 * 검색이 막히면(429) 한도를 잠근다.
 */
export function createWingExecutor(deps: {
  budget: Pick<SessionBudget, "take" | "drain">;
  search: WingExecutor;
}): WingExecutor {
  const { budget, search } = deps;
  return async (key, signal) => {
    budget.take();
    const outcome = await search(key, signal);
    if (outcome.kind === "blocked") budget.drain();
    return outcome;
  };
}
