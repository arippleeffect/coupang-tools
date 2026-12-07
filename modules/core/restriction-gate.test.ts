import { describe, it, expect } from "vitest";
import { createRestrictionGate } from "./restriction-gate";
import type { SearchRestriction } from "@/modules/api/wing-restriction";

const TTL_MS = 600_000;

// 쿠팡윙 확인 요청(비관리 외부 의존성)과 시계만 대역으로 둔다.
function setup(initial: { answer: SearchRestriction | Error; session?: string | null }) {
  const env = {
    answer: initial.answer as SearchRestriction | Error,
    session: initial.session === undefined ? "sess-A" : initial.session,
    time: 0,
    sentChecks: 0,
  };
  const gate = createRestrictionGate({
    check: async () => {
      env.sentChecks += 1;
      if (env.answer instanceof Error) throw env.answer;
      return env.answer;
    },
    getSessionKey: async () => env.session,
    now: () => env.time,
    ttlMs: TTL_MS,
  });
  return { gate, env };
}

describe("카탈로그 매칭 제한 관문", () => {
  it("제한된 계정이면 막는다", async () => {
    const { gate } = setup({ answer: "RESTRICTED" });

    const result = await gate.isRestricted();

    expect(result).toBe(true);
  });

  it("제한되지 않은 계정이면 통과시킨다", async () => {
    const { gate } = setup({ answer: "ALLOWED" });

    const result = await gate.isRestricted();

    expect(result).toBe(false);
  });

  it("확인에 실패하면 막지 않는다", async () => {
    const { gate } = setup({ answer: "UNKNOWN" });

    const result = await gate.isRestricted();

    expect(result).toBe(false);
  });

  it("확인 중 예외가 나도 막지 않는다", async () => {
    const { gate } = setup({ answer: new Error("boom") });

    const result = await gate.isRestricted();

    expect(result).toBe(false);
  });

  it("쿠팡윙 로그인 세션이 없으면 막지 않는다", async () => {
    const { gate } = setup({ answer: "RESTRICTED", session: null });

    const result = await gate.isRestricted();

    expect(result).toBe(false);
  });

  it("같은 세션에서 10분 안에는 직전 확인 결과를 다시 쓴다", async () => {
    const { gate, env } = setup({ answer: "RESTRICTED" });
    await gate.isRestricted();
    env.answer = "ALLOWED";
    env.time = TTL_MS - 1;

    const result = await gate.isRestricted();

    expect(result).toBe(true);
  });

  it("10분이 지나면 다시 확인한다", async () => {
    const { gate, env } = setup({ answer: "RESTRICTED" });
    await gate.isRestricted();
    env.answer = "ALLOWED";
    env.time = TTL_MS;

    const result = await gate.isRestricted();

    expect(result).toBe(false);
  });

  it("다른 계정으로 로그인하면 10분 안이라도 다시 확인한다", async () => {
    const { gate, env } = setup({ answer: "RESTRICTED" });
    await gate.isRestricted();
    env.answer = "ALLOWED";
    env.session = "sess-B";

    const result = await gate.isRestricted();

    expect(result).toBe(false);
  });

  it("확인에 실패한 결과는 다시 쓰지 않는다", async () => {
    const { gate, env } = setup({ answer: "UNKNOWN" });
    await gate.isRestricted();
    env.answer = "RESTRICTED";

    const result = await gate.isRestricted();

    expect(result).toBe(true);
  });

  it("확인 중에 여러 요청이 와도 쿠팡윙에는 확인 요청을 한 번만 보낸다", async () => {
    const { gate, env } = setup({ answer: "RESTRICTED" });

    const results = await Promise.all([gate.isRestricted(), gate.isRestricted(), gate.isRestricted()]);

    expect({ results, sentChecks: env.sentChecks }).toEqual({
      results: [true, true, true],
      sentChecks: 1,
    });
  });
});
