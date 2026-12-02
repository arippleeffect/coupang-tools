import { describe, it, expect } from "vitest";
import { createSessionBudget } from "./session-budget";

// 시계(비관리 의존성)만 대역으로 둔다.
function makeBudget(limit = 3, windowMs = 60_000, cooldownMs = 30_000) {
  const clock = { t: 0 };
  const budget = createSessionBudget({ limit, windowMs, cooldownMs, now: () => clock.t });
  /** 1초 간격으로 times 번 보낸다 */
  const spend = (times: number) => {
    for (let i = 0; i < times; i++) {
      budget.take();
      clock.t += 1_000;
    }
  };
  return { budget, clock, spend };
}

describe("세션 요청 한도 (최근 60초 건수)", () => {
  it("처음에는 바로 보낼 수 있다", () => {
    const { budget } = makeBudget();

    const next = budget.nextAvailableAt();

    expect(next).toBe(0);
  });

  it("한도를 다 쓰면 가장 오래된 요청이 60초를 넘기는 시각까지 기다리게 한다", () => {
    const { budget, spend } = makeBudget(3);
    spend(3);

    const next = budget.nextAvailableAt();

    expect(next).toBe(60_000);
  });

  it("몰아 보내는 동안에는 한도가 늘지 않는다(빨리 보내도 3건에서 멈춤)", () => {
    const { budget, clock } = makeBudget(3);
    budget.take();
    clock.t = 200;
    budget.take();
    clock.t = 400;
    budget.take();
    clock.t = 600;

    const next = budget.nextAvailableAt();

    expect(next).toBe(60_000);
  });

  it("60초가 지난 요청은 세지 않는다", () => {
    const { budget, clock, spend } = makeBudget(3);
    spend(3);
    clock.t = 60_500;

    const next = budget.nextAvailableAt();

    expect(next).toBeLessThanOrEqual(clock.t);
  });

  it("서버가 막으면(429) cooldownMs 동안 보내지 않게 한다", () => {
    const { budget, clock } = makeBudget(3, 60_000, 30_000);
    clock.t = 5_000;

    budget.drain();

    expect(budget.nextAvailableAt()).toBe(35_000);
  });
});
