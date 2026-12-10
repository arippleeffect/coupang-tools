import { describe, it, expect } from "vitest";
import { createWingExecutor } from "./wing-executor";
import { createSessionBudget } from "./session-budget";
import type { WingOutcome } from "./wing-queue-types";

const OK_DATA = { result: [{ productId: 1 }] } as any;
const COOLDOWN_MS = 35_000;

// 쿠팡윙 검색(비관리 외부 의존성)만 대역으로 둔다. 세션 한도는 실제 모듈을 쓴다.
function setup(opts: { searchOutcome?: WingOutcome; budgetLimit?: number } = {}) {
  const sentSearches: string[] = [];
  const budget = createSessionBudget({
    limit: opts.budgetLimit ?? 1,
    windowMs: 60_000,
    cooldownMs: COOLDOWN_MS,
    now: () => 0,
  });
  const execute = createWingExecutor({
    budget,
    search: async (key) => {
      sentSearches.push(key);
      return opts.searchOutcome ?? { kind: "ok", data: OK_DATA };
    },
  });
  return { execute, budget, sentSearches };
}

describe("세션 한도를 쓰는 쿠팡윙 검색 실행", () => {
  it("검색을 보내고 그 결과를 돌려준다", async () => {
    const { execute, sentSearches } = setup();

    const outcome = await execute("123", new AbortController().signal);

    expect({ outcome, sentSearches }).toEqual({
      outcome: { kind: "ok", data: OK_DATA },
      sentSearches: ["123"],
    });
  });

  it("검색을 보내면 세션 요청 한도를 하나 쓴다", async () => {
    const { execute, budget } = setup();

    await execute("123", new AbortController().signal);

    expect(budget.nextAvailableAt()).toBe(60_000);
  });

  it("검색이 막히면(429) 세션 한도를 잠근다", async () => {
    const { execute, budget } = setup({
      searchOutcome: { kind: "blocked" },
      budgetLimit: 10,
    });

    await execute("123", new AbortController().signal);

    expect(budget.nextAvailableAt()).toBe(COOLDOWN_MS);
  });
});
