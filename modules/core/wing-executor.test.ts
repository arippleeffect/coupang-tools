import { describe, it, expect } from "vitest";
import { createWingExecutor } from "./wing-executor";
import { createSessionBudget } from "./session-budget";
import {
  isInstantOutcome,
  timeoutFailure,
  wingFailure,
  WING_MESSAGES,
  type WingOutcome,
} from "./wing-queue-types";

const OK_DATA = { items: [{ pid: 1, iid: 2 }] };
const OK: WingOutcome = { kind: "ok", data: OK_DATA };
const COOLDOWN_MS = 35_000;
const LICENSE_LATCH_MS = 10 * 60_000;

const LICENSE_INVALID: WingOutcome = {
  kind: "error",
  failure: wingFailure("LICENSE_INVALID", WING_MESSAGES.LICENSE_INVALID),
};
const SESSION_EXPIRED: WingOutcome = {
  kind: "error",
  failure: wingFailure("NO_XSRF_TOKEN", WING_MESSAGES.NO_XSRF_TOKEN),
  sessionExpired: true,
};
const LOGIN_REQUIRED: WingOutcome = {
  kind: "error",
  failure: wingFailure("NO_XSRF_TOKEN", WING_MESSAGES.NO_XSRF_TOKEN),
};

/**
 * 프록시 검색(비관리 외부 의존성)과 지문 읽기(브라우저 저장소·쿠키)만 대역으로 둔다.
 * 세션 한도는 실제 모듈을 쓴다. 검색 결과는 script 순서대로, 다 쓰면 ok.
 */
function setup(
  opts: { script?: WingOutcome[]; budgetLimit?: number; duringSearch?: () => void } = {},
) {
  const script = [...(opts.script ?? [])];
  const state = {
    clock: 0,
    tokenFp: "token-a" as string | undefined,
    sessionFp: "session-a" as string | undefined,
  };
  const sentSearches: string[] = [];
  const events = { licenseBlocked: 0, sessionExpired: 0 };
  const budget = createSessionBudget({
    limit: opts.budgetLimit ?? 100,
    windowMs: 60_000,
    cooldownMs: COOLDOWN_MS,
    now: () => state.clock,
  });
  const execute = createWingExecutor({
    budget,
    search: async (key) => {
      sentSearches.push(key);
      opts.duringSearch?.();
      return script.shift() ?? OK;
    },
    getTokenFingerprint: async () => state.tokenFp,
    getSessionFingerprint: async () => state.sessionFp,
    onLicenseBlocked: () => {
      events.licenseBlocked += 1;
    },
    onSessionExpired: () => {
      events.sessionExpired += 1;
    },
    now: () => state.clock,
  });
  const run = (key: string) => execute(key, new AbortController().signal);
  /** 키 여러 개를 차례로 실행한다(래치 중 동작 확인용). */
  const runAll = async (keys: string[]) => {
    const outcomes: WingOutcome[] = [];
    for (const key of keys) outcomes.push(await run(key));
    return outcomes;
  };
  return { execute, run, runAll, budget, sentSearches, events, state };
}

describe("쿠팡윙 검색 실행 — 세션 요청 한도", () => {
  it("검색을 보내고 그 결과를 돌려준다", async () => {
    const { run, sentSearches } = setup();

    const outcome = await run("123");

    expect({ outcome, sentSearches }).toEqual({ outcome: OK, sentSearches: ["123"] });
  });

  it("검색을 보낼 때마다 세션 한도를 하나씩 쓴다(한도 2 → 두 번째에 소진)", async () => {
    const { runAll, budget } = setup({ budgetLimit: 2 });

    await runAll(["1", "2"]);

    expect(budget.nextAvailableAt()).toBe(60_000);
  });

  it("검색이 막히면(blocked) 세션 한도를 잠근다", async () => {
    const { run, budget } = setup({ script: [{ kind: "blocked" }] });

    await run("123");

    expect(budget.nextAvailableAt()).toBe(COOLDOWN_MS);
  });

  it("막힘이 아닌 실패는 세션 한도를 잠그지 않는다", async () => {
    const { run, budget } = setup({
      script: [{ kind: "error", failure: wingFailure("PRE_MATCHING_SEARCH_FAILED", "x") }],
    });

    await run("123");

    expect(budget.nextAvailableAt()).toBe(0);
  });
});

describe("큐가 이미 끊은 실행", () => {
  it("signal 이 abort 돼 있으면 검색 · 한도 소모 없이 시간 초과로 끝낸다", async () => {
    const { execute, sentSearches, budget } = setup({ budgetLimit: 1 });
    const ac = new AbortController();
    ac.abort();

    const outcome = await execute("123", ac.signal);

    expect({ outcome, sentSearches, budgetFree: budget.nextAvailableAt() }).toEqual({
      outcome: { kind: "error", failure: timeoutFailure() },
      sentSearches: [],
      budgetFree: 0,
    });
  });
});

describe("라이선스 래치", () => {
  it("LICENSE_INVALID 가 나면 onLicenseBlocked 를 1번 부르고 그 결과를 돌려준다", async () => {
    const { run, events } = setup({ script: [LICENSE_INVALID] });

    const outcome = await run("1");

    expect({ outcome, licenseBlocked: events.licenseBlocked }).toEqual({
      outcome: LICENSE_INVALID,
      licenseBlocked: 1,
    });
  });

  it("래치 중 다른 키 N개는 검색 0회 · 한도 0 소모 · 안내 추가 0회로 모두 LICENSE_INVALID 다", async () => {
    const { run, runAll, sentSearches, events, budget } = setup({
      script: [LICENSE_INVALID],
      budgetLimit: 2,
    });
    await run("first");

    const outcomes = await runAll(["a", "b", "c"]);

    expect({
      outcomes,
      sentSearches,
      licenseBlocked: events.licenseBlocked,
      budgetFree: budget.nextAvailableAt(),
    }).toEqual({
      outcomes: [LICENSE_INVALID, LICENSE_INVALID, LICENSE_INVALID],
      sentSearches: ["first"],
      licenseBlocked: 1,
      budgetFree: 0,
    });
  });

  it("토큰 지문이 다른 값으로 바뀌면 래치가 풀려 검색을 보낸다", async () => {
    const { run, sentSearches, state } = setup({ script: [LICENSE_INVALID] });
    await run("first");
    state.tokenFp = "token-b";

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: OK, sentSearches: ["first", "next"] });
  });

  it("토큰 지문이 사라지면(라이선스 삭제) 래치가 풀리지 않는다", async () => {
    const { run, sentSearches, state } = setup({ script: [LICENSE_INVALID] });
    await run("first");
    state.tokenFp = undefined;

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: LICENSE_INVALID, sentSearches: ["first"] });
  });

  it("검색 중에 토큰이 바뀌어도 래치는 보내기 전 지문으로 걸려, 새 토큰의 다음 검색은 막히지 않는다", async () => {
    const ref: { state?: { tokenFp: string | undefined } } = {};
    const { run, sentSearches, state } = setup({
      script: [LICENSE_INVALID],
      duringSearch: () => {
        if (ref.state) ref.state.tokenFp = "token-b";
      },
    });
    ref.state = state;
    await run("first");
    ref.state = undefined;

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: OK, sentSearches: ["first", "next"] });
  });

  it("10분이 지나면 같은 토큰이어도 래치가 풀린다", async () => {
    const { run, sentSearches, state } = setup({ script: [LICENSE_INVALID] });
    await run("first");
    state.clock = LICENSE_LATCH_MS;

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: OK, sentSearches: ["first", "next"] });
  });

  it("10분이 되기 전에는 같은 토큰이면 래치가 유지된다", async () => {
    const { run, sentSearches, state } = setup({ script: [LICENSE_INVALID] });
    await run("first");
    state.clock = LICENSE_LATCH_MS - 1;

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: LICENSE_INVALID, sentSearches: ["first"] });
  });
});

describe("세션 만료 래치", () => {
  it("세션 만료 결과가 나면 onSessionExpired 를 1번 부르고 로그인 안내를 돌려준다", async () => {
    const { run, events } = setup({ script: [SESSION_EXPIRED] });

    const outcome = await run("1");

    expect({ outcome, sessionExpired: events.sessionExpired }).toMatchObject({
      outcome: { kind: "error", failure: { code: "NO_XSRF_TOKEN", message: WING_MESSAGES.NO_XSRF_TOKEN } },
      sessionExpired: 1,
    });
  });

  it("래치 중 같은 세션이면 검색 0회 · 한도 0 소모로 NO_XSRF_TOKEN 이고 안내를 다시 부르지 않는다", async () => {
    const { run, runAll, sentSearches, events, budget } = setup({
      script: [SESSION_EXPIRED],
      budgetLimit: 2,
    });
    await run("first");

    const outcomes = await runAll(["a", "b"]);

    expect({
      outcomes,
      sentSearches,
      sessionExpired: events.sessionExpired,
      budgetFree: budget.nextAvailableAt(),
    }).toEqual({
      outcomes: [LOGIN_REQUIRED, LOGIN_REQUIRED],
      sentSearches: ["first"],
      sessionExpired: 1,
      budgetFree: 0,
    });
  });

  it("세션 지문이 바뀌면(다시 로그인) 래치가 풀려 검색을 보낸다", async () => {
    const { run, sentSearches, state } = setup({ script: [SESSION_EXPIRED] });
    await run("first");
    state.sessionFp = "session-b";

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: OK, sentSearches: ["first", "next"] });
  });

  it("검색 중에 세션이 바뀌어도 래치는 보내기 전 지문으로 걸려, 새 세션의 다음 검색은 막히지 않는다", async () => {
    const ref: { state?: { sessionFp: string | undefined } } = {};
    const { run, sentSearches, state } = setup({
      script: [SESSION_EXPIRED],
      duringSearch: () => {
        if (ref.state) ref.state.sessionFp = "session-b";
      },
    });
    ref.state = state;
    await run("first");
    ref.state = undefined;

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: OK, sentSearches: ["first", "next"] });
  });

  it("일반 NO_XSRF_TOKEN(쿠키 없음)은 래치를 걸지 않는다", async () => {
    const { run, sentSearches, events } = setup({ script: [LOGIN_REQUIRED] });
    await run("first");

    const outcome = await run("next");

    expect({ outcome, sentSearches, sessionExpired: events.sessionExpired }).toEqual({
      outcome: OK,
      sentSearches: ["first", "next"],
      sessionExpired: 0,
    });
  });
});

describe("래치를 밖에서 다시 보기", () => {
  it("라이선스가 교체되면(releaseLicenseLatch) 같은 토큰 지문이어도 래치가 풀린다", async () => {
    const { execute, run, sentSearches } = setup({ script: [LICENSE_INVALID] });
    await run("first");
    execute.releaseLicenseLatch();

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: OK, sentSearches: ["first", "next"] });
  });

  it("세션 쿠키가 바뀐 뒤 다시 보면(reevaluateSessionLatch) 세션 래치가 풀리고, 그 뒤 원래 세션으로 돌아와도 막지 않는다", async () => {
    const { execute, run, sentSearches, state } = setup({ script: [SESSION_EXPIRED] });
    await run("first");
    state.sessionFp = "session-b";
    await execute.reevaluateSessionLatch();
    state.sessionFp = "session-a";

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: OK, sentSearches: ["first", "next"] });
  });

  it("같은 세션 그대로 다시 보면(reevaluateSessionLatch) 래치가 유지된다", async () => {
    const { execute, run, sentSearches } = setup({ script: [SESSION_EXPIRED] });
    await run("first");
    await execute.reevaluateSessionLatch();

    const outcome = await run("next");

    expect({ outcome, sentSearches }).toEqual({ outcome: LOGIN_REQUIRED, sentSearches: ["first"] });
  });
});

describe("래치 단락 결과는 즉시 결과로 표시된다(큐가 전송 간격을 기다리지 않게)", () => {
  it("라이선스 래치 중 단락 결과는 즉시 결과이고, 실제 검색 결과는 아니다", async () => {
    const { run } = setup({ script: [LICENSE_INVALID] });
    const first = await run("first");

    const latched = await run("next");

    expect({ first: isInstantOutcome(first), latched: isInstantOutcome(latched) }).toEqual({
      first: false,
      latched: true,
    });
  });

  it("세션 래치 중 로그인 안내 단락 결과는 즉시 결과이고, 실제 검색 결과는 아니다", async () => {
    const { run } = setup({ script: [SESSION_EXPIRED] });
    const first = await run("first");

    const latched = await run("next");

    expect({ first: isInstantOutcome(first), latched: isInstantOutcome(latched) }).toEqual({
      first: false,
      latched: true,
    });
  });
});
