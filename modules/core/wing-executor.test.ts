import { describe, it, expect } from "vitest";
import { createGatedWingExecutor } from "./wing-executor";
import { createSessionBudget } from "./session-budget";
import { WING_MESSAGES, type WingOutcome } from "./wing-queue-types";

const OK_DATA = { result: [{ productId: 1 }] } as any;
const COOLDOWN_MS = 35_000;

// 쿠팡윙 검색(비관리 외부 의존성)과 제한 확인 응답만 대역으로 둔다. 세션 한도는 실제 모듈을 쓴다.
function setup(opts: { restricted: boolean; searchOutcome?: WingOutcome; budgetLimit?: number }) {
  const sentSearches: string[] = [];
  const budget = createSessionBudget({
    limit: opts.budgetLimit ?? 1,
    windowMs: 60_000,
    cooldownMs: COOLDOWN_MS,
    now: () => 0,
  });
  const execute = createGatedWingExecutor({
    isRestricted: async () => opts.restricted,
    budget,
    search: async (key) => {
      sentSearches.push(key);
      return opts.searchOutcome ?? { kind: "ok", data: OK_DATA };
    },
  });
  return { execute, budget, sentSearches };
}

describe("제한 확인을 거치는 쿠팡윙 검색 실행", () => {
  it("제한된 계정이면 검색을 보내지 않고 제한 안내로 끝낸다", async () => {
    const { execute, sentSearches } = setup({ restricted: true });

    const outcome = await execute("123", new AbortController().signal);

    expect({ outcome, sentSearches }).toEqual({
      outcome: {
        kind: "error",
        failure: {
          ok: false,
          code: "SEARCH_RESTRICTED",
          message: WING_MESSAGES.SEARCH_RESTRICTED,
          error: WING_MESSAGES.SEARCH_RESTRICTED,
        },
      },
      sentSearches: [],
    });
  });

  it("제한된 계정이면 세션 요청 한도를 쓰지 않는다", async () => {
    const { execute, budget } = setup({ restricted: true });

    await execute("123", new AbortController().signal);

    expect(budget.nextAvailableAt()).toBe(0);
  });

  it("제한되지 않은 계정이면 검색을 보내고 그 결과를 돌려준다", async () => {
    const { execute, sentSearches } = setup({ restricted: false });

    const outcome = await execute("123", new AbortController().signal);

    expect({ outcome, sentSearches }).toEqual({
      outcome: { kind: "ok", data: OK_DATA },
      sentSearches: ["123"],
    });
  });

  it("검색을 보내면 세션 요청 한도를 하나 쓴다", async () => {
    const { execute, budget } = setup({ restricted: false });

    await execute("123", new AbortController().signal);

    expect(budget.nextAvailableAt()).toBe(60_000);
  });

  it("검색이 막히면(429) 세션 한도를 잠근다", async () => {
    const { execute, budget } = setup({
      restricted: false,
      searchOutcome: { kind: "blocked" },
      budgetLimit: 10,
    });

    await execute("123", new AbortController().signal);

    expect(budget.nextAvailableAt()).toBe(COOLDOWN_MS);
  });

  it("제한 확인 중에 큐가 요청을 끊으면 검색을 보내지 않는다", async () => {
    const ac = new AbortController();
    const sentSearches: string[] = [];
    const execute = createGatedWingExecutor({
      isRestricted: async () => {
        ac.abort();
        return false;
      },
      budget: createSessionBudget({ limit: 1, windowMs: 60_000, cooldownMs: COOLDOWN_MS, now: () => 0 }),
      search: async (key) => {
        sentSearches.push(key);
        return { kind: "ok", data: OK_DATA };
      },
    });

    const outcome = await execute("123", ac.signal);

    expect({ outcome, sentSearches }).toEqual({
      outcome: {
        kind: "error",
        failure: {
          ok: false,
          code: "PRE_MATCHING_SEARCH_FAILED",
          message: WING_MESSAGES.TIMEOUT,
          error: WING_MESSAGES.TIMEOUT,
        },
      },
      sentSearches: [],
    });
  });
});
