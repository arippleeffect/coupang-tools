import type { WingExecutor } from "./wing-queue";
import type { SessionBudget } from "./session-budget";
import {
  markInstantOutcome,
  timeoutFailure,
  wingFailure,
  WING_MESSAGES,
  type WingOutcome,
} from "./wing-queue-types";

/** 같은 토큰으로 관리자가 다시 활성화한 경우에도 스스로 풀리도록 라이선스 래치를 이 시간 뒤에 푼다. */
const LICENSE_LATCH_MS = 10 * 60_000;

export type LatchedWingExecutor = WingExecutor & {
  /** 라이선스가 교체되면 부른다 — 같은 토큰이어도 래치를 푼다. */
  releaseLicenseLatch(): void;
  /** 세션 쿠키가 바뀌면 부른다 — 세션 지문이 래치 때와 다르면 래치를 푼다. */
  reevaluateSessionLatch(): Promise<void>;
};

/**
 * 큐가 부르는 쿠팡윙 검색 실행기. 검색을 실행할 때마다 세션 요청 한도를 하나 쓰고,
 * 검색이 막히면 세션 한도를 잠근다.
 *
 * 래치 두 개로 프록시에 소용없는 요청을 보내지 않는다.
 * - 라이선스 래치: LICENSE_INVALID 가 나면 그때의 토큰 지문을 기록하고, 지문이 다른 값으로 바뀌거나
 *   10분이 지날 때까지 검색 · 한도 소모 없이 LICENSE_INVALID 로 끝낸다(지문이 사라져도 유지).
 * - 세션 래치: 세션 만료(sessionExpired)가 나면 그때의 세션 지문을 기록하고, 같은 세션이면
 *   검색 없이 로그인 안내(NO_XSRF_TOKEN)로 끝낸다. 세션 지문이 바뀌면 푼다.
 */
export function createWingExecutor(deps: {
  budget: Pick<SessionBudget, "take" | "drain">;
  search: WingExecutor;
  /** 저장된 라이선스 토큰의 지문. 라이선스가 없으면 undefined. */
  getTokenFingerprint: () => Promise<string | undefined>;
  /** 쿠팡윙 세션 쿠키의 지문. 쿠키가 없으면 undefined. */
  getSessionFingerprint: () => Promise<string | undefined>;
  onLicenseBlocked: () => void;
  onSessionExpired: () => void;
  now: () => number;
}): LatchedWingExecutor {
  const { budget, search, now } = deps;
  let licenseLatch: { tokenFp: string | undefined; at: number } | null = null;
  let sessionLatch: { sessionFp: string | undefined } | null = null;

  const licenseInvalid = (): WingOutcome =>
    markInstantOutcome({
      kind: "error",
      failure: wingFailure("LICENSE_INVALID", WING_MESSAGES.LICENSE_INVALID),
    });
  const loginRequired = (): WingOutcome =>
    markInstantOutcome({
      kind: "error",
      failure: wingFailure("NO_XSRF_TOKEN", WING_MESSAGES.NO_XSRF_TOKEN),
    });

  const execute: WingExecutor = async (key, signal) => {
    // 지문은 보내기 전에 읽는다 — 요청 중에 라이선스 · 세션이 바뀌어도 새 값을 래치하지 않게.
    const tokenFp = await deps.getTokenFingerprint();
    const sessionFp = await deps.getSessionFingerprint();
    if (licenseLatch) {
      const replaced = tokenFp !== undefined && tokenFp !== licenseLatch.tokenFp;
      if (replaced || now() - licenseLatch.at >= LICENSE_LATCH_MS) licenseLatch = null;
      else return licenseInvalid();
    }
    if (sessionLatch) {
      if (sessionFp === sessionLatch.sessionFp) return loginRequired();
      sessionLatch = null;
    }
    // 지문을 읽는 사이 큐가 끊었으면 한도를 쓰지 않는다.
    if (signal.aborted) return { kind: "error", failure: timeoutFailure() };

    budget.take();
    const outcome = await search(key, signal);
    if (outcome.kind === "blocked") budget.drain();
    if (outcome.kind === "error" && outcome.failure.code === "LICENSE_INVALID") {
      licenseLatch = { tokenFp, at: now() };
      deps.onLicenseBlocked();
    }
    if (outcome.kind === "error" && outcome.sessionExpired) {
      sessionLatch = { sessionFp };
      deps.onSessionExpired();
    }
    return outcome;
  };

  return Object.assign(execute, {
    releaseLicenseLatch() {
      licenseLatch = null;
    },
    async reevaluateSessionLatch() {
      if (!sessionLatch) return;
      const sessionFp = await deps.getSessionFingerprint();
      if (sessionLatch && sessionFp !== sessionLatch.sessionFp) sessionLatch = null;
    },
  });
}
