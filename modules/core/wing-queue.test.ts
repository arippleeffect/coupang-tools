import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWingQueue, type WingQueueListener } from "./wing-queue";
import {
  markInstantOutcome,
  timeoutFailure,
  WING_MESSAGES,
  wingFailure,
  type QueueResult,
  type WingOutcome,
  type WingProxyResult,
} from "./wing-queue-types";

/** 가짜 실행기가 결과를 돌려주기까지 걸리는 기본 시간 */
const LATENCY = 100;

type Step = {
  outcome?: WingOutcome;
  rejects?: boolean;
  throwsSync?: boolean;
  latency?: number;
};

const dataOf = (n: number): WingProxyResult => ({ items: [{ pid: n, iid: n }] });
const okStep = (n = 0): Step => ({ outcome: { kind: "ok", data: dataOf(n) } });
const okResult = (n = 0): QueueResult => ({ ok: true, data: dataOf(n) });
const BLOCKED: Step = { outcome: { kind: "blocked" } };
const HTML: Step = { outcome: { kind: "html" } };
const SEARCH_FAILED = wingFailure("PRE_MATCHING_SEARCH_FAILED", "검색 실패");
const ERROR: Step = { outcome: { kind: "error", failure: SEARCH_FAILED } };
const CANCELLED = wingFailure("CANCELLED", WING_MESSAGES.CANCELLED);
const RATE_LIMITED = wingFailure("RATE_LIMITED", WING_MESSAGES.RATE_LIMITED);
const NO_PRODUCT_ID = wingFailure("NO_PRODUCT_ID", WING_MESSAGES.NO_PRODUCT_ID);

/**
 * 가짜 실행기: 호출 시각을 기록하고 script 의 결과를 차례로 돌려준다(다 쓰면 fallback).
 * signal 을 따르는 「네트워크 활동 중」 카운터를 가진다 — abort 되거나 응답이 오면 내려간다.
 */
function createHarness(
  script: Step[] = [],
  fallback: Step = okStep(),
  nextSendAt?: (calls: { key: string; at: number }[]) => number,
  sendIntervalMs?: number,
) {
  const calls: { key: string; at: number; signal: AbortSignal }[] = [];
  const network = { active: 0, max: 0 };

  const execute = (key: string, signal: AbortSignal): Promise<WingOutcome> => {
    const step = script[calls.length] ?? fallback;
    calls.push({ key, at: Date.now(), signal });
    if (step.throwsSync) throw new Error("실행기 동기 예외");
    network.active += 1;
    network.max = Math.max(network.max, network.active);
    let open = true;
    const release = () => {
      if (!open) return;
      open = false;
      network.active -= 1;
    };
    signal.addEventListener("abort", release);
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        release();
        if (step.rejects) reject(new Error("실행기 예외"));
        else resolve(step.outcome as WingOutcome);
      }, step.latency ?? LATENCY);
    });
  };

  const queue = createWingQueue({
    execute,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    nextSendAt: nextSendAt && (() => nextSendAt(calls)),
    sendIntervalMs,
  });
  const sent = () => calls.map(({ key, at }) => [key, at]);
  return { queue, calls, network, sent };
}

function recorder() {
  const attempts: number[] = [];
  const results: QueueResult[] = [];
  const listener: WingQueueListener = {
    onAttempt: (n) => {
      attempts.push(n);
    },
    onSettle: (result) => {
      results.push(result);
    },
  };
  return { attempts, results, listener };
}

/** 동작 하나를 하고 가짜 시계를 ms 만큼 돌린다 */
async function actThenWait(action: () => void, ms: number) {
  action();
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("쿠팡윙 요청 큐", () => {
  describe("기준 1 — 동시에 하나씩, 1초 간격으로 보낸다", () => {
    it("서로 다른 키 3개는 앞 요청이 끝나고 1000ms 뒤에 하나씩 보내고 동시에 둘 이상 실행하지 않는다", async () => {
      const h = createHarness();
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);
      h.queue.enqueue("A", "a3", "c", recorder().listener);

      await vi.advanceTimersByTimeAsync(10_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["b", 1100],
        ["c", 2200],
      ]);
      expect(h.network.max).toBe(1);
    });

    it("같은 틱에 세 번 넣어도 처음에는 실행기를 한 번만 부른다", async () => {
      const h = createHarness();
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);
      h.queue.enqueue("A", "a3", "c", recorder().listener);

      await vi.advanceTimersByTimeAsync(0);

      expect(h.calls).toHaveLength(1);
    });
  });

  describe("기준 1-1 — 요청 사이 간격은 바꿀 수 있다", () => {
    it("간격을 200ms 로 주면 앞 요청이 끝나고 200ms 뒤에 다음 요청을 보낸다", async () => {
      const h = createHarness([], okStep(), undefined, 200);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);
      h.queue.enqueue("A", "a3", "c", recorder().listener);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["b", 300],
        ["c", 600],
      ]);
    });
  });

  describe("기준 1-1b — 요청 없이 끝난 결과는 간격을 만들지 않는다", () => {
    it("즉시 결과(래치 단락) 뒤의 다음 요청은 간격 없이 바로 처리한다", async () => {
      const instant: Step = {
        outcome: markInstantOutcome({ kind: "error", failure: SEARCH_FAILED }),
        latency: 0,
      };
      const h = createHarness([], instant, undefined, 6_000);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);
      h.queue.enqueue("A", "a3", "c", recorder().listener);

      await vi.advanceTimersByTimeAsync(100);

      // 간격(6000ms)을 두지 않으므로 100ms 안에 세 요청이 모두 나간다.
      expect(h.sent().map(([key]) => key)).toEqual(["a", "b", "c"]);
    });
  });

  describe("기준 1-2 — IP 한도가 풀리는 시각까지 기다린다", () => {
    it("다음 보낼 수 있는 시각이 1초 간격보다 늦으면 그 시각에 보낸다", async () => {
      const h = createHarness([], okStep(), (calls) => (calls.length >= 1 ? 5_000 : 0));
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);

      await vi.advanceTimersByTimeAsync(10_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["b", 5_000],
      ]);
    });

    it("한도 때문에 기다리는 동안 대기자에게 알리고 그 시각을 대기 끝으로 보여 준다", async () => {
      const h = createHarness([], okStep(), (calls) => (calls.length >= 1 ? 5_000 : 0));
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);
      const notified: string[] = [];
      h.queue.subscribeStatus((owner) => notified.push(owner));

      await vi.advanceTimersByTimeAsync(200);

      expect({ notified, status: h.queue.getStatus("A") }).toEqual({
        notified: ["A"],
        status: { pausedUntil: 5_000, remaining: 1, waitReason: "limit" },
      });
    });

    it("한도 대기가 끝나 보내기 시작하면 알리고 대기 표시가 사라진다", async () => {
      const h = createHarness([], okStep(), (calls) => (calls.length >= 1 ? 5_000 : 0));
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);
      await vi.advanceTimersByTimeAsync(200);
      const notified: string[] = [];
      h.queue.subscribeStatus((owner) => notified.push(owner));

      await vi.advanceTimersByTimeAsync(4_800);

      expect({ notified, status: h.queue.getStatus("A") }).toEqual({
        notified: ["A"],
        status: { pausedUntil: null, remaining: 1 },
      });
    });

    it("평소 요청 사이 간격(1초)은 대기로 보이지 않는다", async () => {
      const h = createHarness();
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);

      await vi.advanceTimersByTimeAsync(200);

      expect(h.queue.getStatus("A")).toEqual({ pausedUntil: null, remaining: 1 });
    });
  });

  describe("기준 2 — 실패·예외·받을 사람 없는 성공 뒤에도 1초 간격을 지킨다", () => {
    it.each([
      ["오류 결과", ERROR, 1100],
      ["실행기 거부(비동기 예외)", { rejects: true } as Step, 1100],
      ["실행기 동기 예외", { throwsSync: true } as Step, 1000],
    ])("첫 결과가 %s 이면 다음 호출은 끝난 뒤 1000ms 뒤다", async (_label, first, expectedAt) => {
      const h = createHarness([first]);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("B", "b1", "b", recorder().listener);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["b", expectedAt],
      ]);
    });

    it("실행 중 대기자가 모두 취소된 성공 응답 뒤에도 다음 호출은 1000ms 뒤다", async () => {
      const h = createHarness();
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("B", "b1", "b", recorder().listener);
      await vi.advanceTimersByTimeAsync(10);

      await actThenWait(() => h.queue.cancel("A", ["a1"]), 5_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["b", 1100],
      ]);
    });
  });

  describe("기준 3 — 막히면 모든 요청이 점점 길게 기다린다", () => {
    it("막히면 10초 동안 다른 키도 보내지 않고, 막힌 키를 먼저 다시 보낸다", async () => {
      const h = createHarness([BLOCKED]);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("B", "b1", "b", recorder().listener);

      await vi.advanceTimersByTimeAsync(30_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["a", 10_100],
        ["b", 11_200],
      ]);
    });

    it("연속으로 막히면 10·20·40·60·60초를 기다린다", async () => {
      const h = createHarness([BLOCKED, BLOCKED, BLOCKED, BLOCKED, BLOCKED]);
      h.queue.enqueue("A", "a1", "a", recorder().listener);

      await vi.advanceTimersByTimeAsync(300_000);

      expect(h.calls.map((c) => c.at)).toEqual([0, 10_100, 30_200, 70_300, 130_400, 190_500]);
    });

    it("한 번 성공한 뒤 다음 막힘은 다시 10초를 기다린다", async () => {
      const h = createHarness([BLOCKED, BLOCKED, okStep(), BLOCKED]);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      await vi.advanceTimersByTimeAsync(40_000);
      h.queue.enqueue("B", "b1", "b", recorder().listener);

      await vi.advanceTimersByTimeAsync(60_000);

      expect(h.sent().slice(3)).toEqual([
        ["b", 40_000],
        ["b", 50_100],
      ]);
    });
  });

  describe("기준 4 — HTML 응답은 한 번만 새 토큰으로 다시 보낸다", () => {
    it("HTML 이 한 번 오면 1000ms 뒤 같은 키를 다시 보내고 재시도 표시는 하지 않는다", async () => {
      const h = createHarness([HTML]);
      const rec = recorder();
      h.queue.enqueue("A", "a1", "a", rec.listener);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["a", 1100],
      ]);
      expect(rec.attempts).toEqual([]);
      expect(rec.results).toEqual([okResult()]);
    });

    it("다시 보낸 요청도 HTML 이면 막힘처럼 10초 기다리고 재시도 1회째를 알린다", async () => {
      const h = createHarness([HTML, HTML]);
      const rec = recorder();
      h.queue.enqueue("A", "a1", "a", rec.listener);

      await vi.advanceTimersByTimeAsync(20_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["a", 1100],
        ["a", 11_200],
      ]);
      expect(rec.attempts).toEqual([1]);
    });
  });

  describe("기준 5 — 11번째 막힘이면 요청 과다로 끝낸다", () => {
    it("재시도 1~10회를 알리고 11번째 막힘에 RATE_LIMITED 로 끝내며, 다음 항목은 그 막힘의 60초 대기 뒤에 보낸다", async () => {
      const h = createHarness(Array.from({ length: 11 }, () => BLOCKED));
      const recA = recorder();
      h.queue.enqueue("A", "a1", "a", recA.listener);
      h.queue.enqueue("B", "b1", "b", recorder().listener);

      await vi.advanceTimersByTimeAsync(600_000);

      expect(recA.attempts).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(recA.results).toEqual([RATE_LIMITED]);
      expect(h.sent().slice(10)).toEqual([
        ["a", 491_000],
        ["b", 551_100],
      ]);
    });
  });

  describe("기준 6 — 탭 단위 취소", () => {
    it("A 의 요청만 취소하면 A 는 CANCELLED, B 는 그대로 처리된다", async () => {
      const h = createHarness();
      const recA = recorder();
      const recB = recorder();
      h.queue.enqueue("A", "a1", "a", recA.listener);
      h.queue.enqueue("B", "b1", "b", recB.listener);

      await actThenWait(() => h.queue.cancel("A", ["a1"]), 5_000);

      expect(recA.results).toEqual([CANCELLED]);
      expect(recB.results).toEqual([okResult()]);
      expect(h.sent()).toEqual([["b", 0]]);
    });

    it("이미 결과를 받은 요청을 취소하면 결과를 다시 보내지 않는다", async () => {
      const h = createHarness();
      const rec = recorder();
      h.queue.enqueue("A", "a1", "a", rec.listener);
      await vi.advanceTimersByTimeAsync(5_000);

      h.queue.cancel("A", ["a1"]);

      expect(rec.results).toEqual([okResult()]);
    });
  });

  describe("기준 7 — 합쳐진 요청 중 하나를 실행 중에 취소", () => {
    it("늦게 온 성공은 취소한 A 에게 다시 가지 않고 B 만 받는다", async () => {
      const h = createHarness();
      const recA = recorder();
      const recB = recorder();
      h.queue.enqueue("A", "a1", "k", recA.listener);
      h.queue.enqueue("B", "b1", "k", recB.listener);
      await vi.advanceTimersByTimeAsync(10);

      await actThenWait(() => h.queue.cancel("A", ["a1"]), 1_000);

      expect(recA.results).toEqual([CANCELLED]);
      expect(recB.results).toEqual([okResult()]);
      expect(h.calls).toHaveLength(1);
    });
  });

  describe("기준 8 — 유일한 대기자를 취소한 뒤 같은 키로 합류", () => {
    it("실행 중 A 를 취소한 뒤 B 가 같은 키로 붙으면 B 가 늦은 성공을 받는다", async () => {
      const h = createHarness();
      const recB = recorder();
      h.queue.enqueue("A", "a1", "k", recorder().listener);
      await vi.advanceTimersByTimeAsync(10);
      h.queue.cancel("A", ["a1"]);

      await actThenWait(() => h.queue.enqueue("B", "b1", "k", recB.listener), 1_000);

      expect(recB.results).toEqual([okResult()]);
      expect(h.calls).toHaveLength(1);
    });
  });

  describe("기준 9 — 실행 중 유일한 대기자 제거", () => {
    it("응답이 막힘이면 다시 보내지 않고 다른 키도 10초 기다린다", async () => {
      const h = createHarness([BLOCKED]);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("B", "b1", "b", recorder().listener);
      await vi.advanceTimersByTimeAsync(10);

      await actThenWait(() => h.queue.removeOwner("A"), 30_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["b", 10_100],
      ]);
    });

    it.each([
      ["HTML", HTML],
      ["오류", ERROR],
    ])(
      "응답이 %s 이면 같은 키를 다시 보내지 않고 대기도 걸지 않아 다음 키는 1000ms 뒤에 나간다",
      async (_label, outcome) => {
        const h = createHarness([outcome]);
        h.queue.enqueue("A", "a1", "a", recorder().listener);
        h.queue.enqueue("B", "b1", "b", recorder().listener);
        await vi.advanceTimersByTimeAsync(10);

        await actThenWait(() => h.queue.removeOwner("A"), 5_000);

        expect(h.sent()).toEqual([
          ["a", 0],
          ["b", 1100],
        ]);
      },
    );

    it("응답이 성공이면 보관되어 같은 키 요청은 실행기를 부르지 않는다", async () => {
      const h = createHarness();
      const recC = recorder();
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      await vi.advanceTimersByTimeAsync(10);
      h.queue.removeOwner("A");
      await vi.advanceTimersByTimeAsync(5_000);

      h.queue.enqueue("C", "c1", "a", recC.listener);

      expect(recC.results).toEqual([okResult()]);
      expect(h.calls).toHaveLength(1);
    });
  });

  describe("기준 10 — 대기 중인 owner 제거", () => {
    it("아직 보내지 않은 A 의 항목은 실행되지 않고 결과도 보내지 않는다", async () => {
      const h = createHarness();
      const recA = recorder();
      h.queue.enqueue("A", "a1", "a", recA.listener);

      await actThenWait(() => h.queue.removeOwner("A"), 5_000);

      expect(h.calls).toHaveLength(0);
      expect(recA.results).toEqual([]);
    });
  });

  describe("기준 11 — 결과를 받는 쪽의 오류가 다른 대기자와 큐를 막지 않는다", () => {
    it("A 의 결과 처리가 owner 를 제거하고 throw 해도 B 는 성공을 받고 다음 항목이 실행된다", async () => {
      const h = createHarness();
      const recB = recorder();
      const throwingA: WingQueueListener = {
        onSettle: () => {
          h.queue.removeOwner("A");
          throw new Error("포트가 닫힘");
        },
      };
      h.queue.enqueue("A", "a1", "k", throwingA);
      h.queue.enqueue("B", "b1", "k", recB.listener);
      h.queue.enqueue("C", "c1", "c", recorder().listener);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(recB.results).toEqual([okResult()]);
      expect(h.sent()).toEqual([
        ["k", 0],
        ["c", 1100],
      ]);
    });
  });

  describe("기준 12 — 실행 감시 25초", () => {
    it("끝나지 않는 실행은 25초에 abort 하고 네트워크가 멈춘 뒤 시간 초과로 끝내며, 1초 뒤 다음 항목을 보내고 늦은 결과는 버린다", async () => {
      // A 의 늦은 결과(data 7)는 B 가 실행 중인 26_050ms 에 도착한다.
      const h = createHarness([{ ...okStep(7), latency: 26_050 }]);
      const recB = recorder();
      const settledA: { at: number; active: number; aborted: boolean; result: QueueResult }[] = [];
      h.queue.enqueue("A", "a1", "a", {
        onSettle: (result) => {
          settledA.push({
            at: Date.now(),
            active: h.network.active,
            aborted: h.calls[0].signal.aborted,
            result,
          });
        },
      });
      h.queue.enqueue("B", "b1", "b", recB.listener);

      await vi.advanceTimersByTimeAsync(60_000);

      expect(settledA).toEqual([
        { at: 25_000, active: 0, aborted: true, result: timeoutFailure() },
      ]);
      expect(recB.results).toEqual([okResult(0)]);
      expect(h.sent()).toEqual([
        ["a", 0],
        ["b", 26_000],
      ]);
      expect(h.network.max).toBe(1);
    });
  });

  describe("기준 12 — 정상 종료한 실행", () => {
    it("제때 끝난 실행의 signal 은 25초가 지나도 abort 되지 않는다", async () => {
      const h = createHarness();
      h.queue.enqueue("A", "a1", "a", recorder().listener);

      await vi.advanceTimersByTimeAsync(30_000);

      expect(h.calls.map((c) => c.signal.aborted)).toEqual([false]);
    });
  });

  describe("기준 13 — 성공 결과 10분 보관", () => {
    it("성공한 키를 다른 owner 가 다시 요청하면 실행기 없이 바로 성공을 받는다", async () => {
      const h = createHarness();
      const recB = recorder();
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      await vi.advanceTimersByTimeAsync(5_000);

      h.queue.enqueue("B", "b1", "a", recB.listener);

      expect(recB.results).toEqual([okResult()]);
      expect(h.calls).toHaveLength(1);
    });

    it("보관한 지 10분 1ms 가 지나면 실행기를 다시 부른다", async () => {
      const h = createHarness();
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      await vi.advanceTimersByTimeAsync(LATENCY + 600_001);

      await actThenWait(() => h.queue.enqueue("B", "b1", "a", recorder().listener), 10);

      expect(h.calls).toHaveLength(2);
    });
  });

  describe("기준 14 — 일반 오류는 재시도·대기 없이 끝내고 막힘 단계를 바꾸지 않는다", () => {
    it("오류는 그대로 정산하고, 그 뒤 막힘 대기는 앞 막힘에 이어 20초다", async () => {
      const h = createHarness([BLOCKED, ERROR, BLOCKED]);
      const recA = recorder();
      h.queue.enqueue("A", "a1", "a", recA.listener);
      h.queue.enqueue("B", "b1", "b", recorder().listener);

      await vi.advanceTimersByTimeAsync(60_000);

      expect(recA.results).toEqual([SEARCH_FAILED]);
      expect(h.sent()).toEqual([
        ["a", 0],
        ["a", 10_100],
        ["b", 11_200],
        ["b", 31_300],
      ]);
    });

    it("실행기가 throw 하면 PRE_MATCHING_SEARCH_FAILED 로 정산한다", async () => {
      const h = createHarness([{ rejects: true }]);
      const rec = recorder();
      h.queue.enqueue("A", "a1", "a", rec.listener);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(rec.results).toEqual([
        expect.objectContaining({ ok: false, code: "PRE_MATCHING_SEARCH_FAILED" }),
      ]);
    });
  });

  describe("기준 15 — 키워드 정리", () => {
    it.each([[""], ["   "], [null], [undefined]])(
      "키워드가 %j 이면 실행기 없이 NO_PRODUCT_ID 로 끝낸다",
      async (keyword) => {
        const h = createHarness();
        const rec = recorder();

        await actThenWait(() => h.queue.enqueue("A", "a1", keyword, rec.listener), 5_000);

        expect(rec.results).toEqual([NO_PRODUCT_ID]);
        expect(h.calls).toHaveLength(0);
      },
    );

    it("앞뒤 공백은 지운 키로 실행기에 보낸다", async () => {
      const h = createHarness();

      await actThenWait(() => h.queue.enqueue("A", "a1", "  12345  ", recorder().listener), 1_000);

      expect(h.calls.map((c) => c.key)).toEqual(["12345"]);
    });
  });

  describe("기준 16 — 대기 상태 알림과 늦은 합류", () => {
    it("막힘 대기 중에 새 owner 가 요청하면 그 owner 에게 알리고 대기 시각을 보여 준다", async () => {
      const h = createHarness([BLOCKED]);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      await vi.advanceTimersByTimeAsync(200);
      const notified: string[] = [];
      h.queue.subscribeStatus((owner) => notified.push(owner));

      h.queue.enqueue("C", "c1", "c", recorder().listener);

      expect(notified).toEqual(["C"]);
      expect(h.queue.getStatus("C")).toEqual({ pausedUntil: 10_100, remaining: 1 });
    });

    it("막힘 대기 중이라도 대기자가 없는 owner 의 상태는 대기 없음·0건이다", async () => {
      const h = createHarness([BLOCKED]);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      await vi.advanceTimersByTimeAsync(200);

      const status = h.queue.getStatus("Z");

      expect(status).toEqual({ pausedUntil: null, remaining: 0 });
    });

    it("막힘 대기가 시작되면 대기자가 있는 모든 owner 에게 알린다", async () => {
      const h = createHarness([BLOCKED]);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("B", "b1", "b", recorder().listener);
      const notified: string[] = [];
      h.queue.subscribeStatus((owner) => notified.push(owner));

      await vi.advanceTimersByTimeAsync(200);

      expect(notified.sort()).toEqual(["A", "B"]);
    });

    it("대기가 끝나 다음 전송을 시작하면 모든 owner 에게 알리고 대기 시각이 사라진다", async () => {
      const h = createHarness([BLOCKED]);
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("B", "b1", "b", recorder().listener);
      await vi.advanceTimersByTimeAsync(200);
      const notified: string[] = [];
      h.queue.subscribeStatus((owner) => notified.push(owner));

      await vi.advanceTimersByTimeAsync(9_900);

      expect(notified.sort()).toEqual(["A", "B"]);
      expect(h.queue.getStatus("B")).toEqual({ pausedUntil: null, remaining: 1 });
    });

    it("재시도 중인 항목에 늦게 합류한 대기자는 바로 현재 재시도 횟수를 받는다", async () => {
      const h = createHarness([BLOCKED]);
      const recB = recorder();
      h.queue.enqueue("A", "a1", "k", recorder().listener);
      await vi.advanceTimersByTimeAsync(200);

      h.queue.enqueue("B", "b1", "k", recB.listener);

      expect(recB.attempts).toEqual([1]);
    });
  });

  describe("기준 17 — 구독 해제·작업 상태·대기 요청 목록", () => {
    it("구독을 해제하면 상태·작업 알림이 오지 않는다", async () => {
      const h = createHarness();
      const statuses: string[] = [];
      const works: boolean[] = [];
      h.queue.subscribeStatus((owner) => statuses.push(owner))();
      h.queue.subscribeWorkState((hasWork) => works.push(hasWork))();

      await actThenWait(() => h.queue.enqueue("A", "a1", "a", recorder().listener), 5_000);

      expect(statuses).toEqual([]);
      expect(works).toEqual([]);
    });

    it("첫 요청에 true, 마지막 항목이 끝나면 false 를 한 번씩 알린다", async () => {
      const h = createHarness();
      const works: boolean[] = [];
      h.queue.subscribeWorkState((hasWork) => works.push(hasWork));
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(works).toEqual([true, false]);
    });

    it("대기자 없는 막힘으로 대기 시각만 남아도 작업 없음(false)을 알린다", async () => {
      const h = createHarness([BLOCKED]);
      const works: boolean[] = [];
      h.queue.subscribeWorkState((hasWork) => works.push(hasWork));
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      await vi.advanceTimersByTimeAsync(10);

      await actThenWait(() => h.queue.removeOwner("A"), 1_000);

      expect(works).toEqual([true, false]);
    });

    it("대기 요청 목록에는 그 owner 의 살아 있는 대기자만 나온다", async () => {
      const h = createHarness();
      h.queue.enqueue("A", "a1", "a", recorder().listener);
      h.queue.enqueue("A", "a2", "b", recorder().listener);
      h.queue.enqueue("A", "a3", "c", recorder().listener);
      h.queue.enqueue("B", "b1", "d", recorder().listener);

      h.queue.cancel("A", ["a1"]);

      expect(h.queue.getPendingReqIds("A")).toEqual(["a2", "a3"]);
    });
  });

  describe("기준 18 — 알림 안에서 다시 취소·제거해도 큐가 꼬이지 않는다", () => {
    it("재시도 알림 안에서 owner 를 제거하면 막힌 항목을 다시 보내지 않고 다른 owner 는 계속 처리된다", async () => {
      const h = createHarness([BLOCKED]);
      const recB = recorder();
      h.queue.enqueue("A", "a1", "a", {
        onAttempt: () => h.queue.removeOwner("A"),
        onSettle: () => {},
      });
      h.queue.enqueue("B", "b1", "b", recB.listener);

      await vi.advanceTimersByTimeAsync(30_000);

      expect(h.sent()).toEqual([
        ["a", 0],
        ["b", 10_100],
      ]);
      expect(recB.results).toEqual([okResult()]);
    });

    it("앞 대기자의 재시도 알림 안에서 취소된 대기자는 재시도 알림을 받지 않는다", async () => {
      const h = createHarness([BLOCKED]);
      const recB = recorder();
      h.queue.enqueue("A", "a1", "k", {
        onAttempt: () => h.queue.cancel("B", ["b1"]),
        onSettle: () => {},
      });
      h.queue.enqueue("B", "b1", "k", recB.listener);

      await vi.advanceTimersByTimeAsync(200);

      expect(recB.attempts).toEqual([]);
      expect(recB.results).toEqual([CANCELLED]);
    });

    it("상태 구독자 안에서 취소하면 막힌 항목을 다시 보내지 않고 다른 owner 는 계속 처리된다", async () => {
      const h = createHarness([BLOCKED]);
      const recA = recorder();
      const recB = recorder();
      h.queue.enqueue("A", "a1", "a", recA.listener);
      h.queue.enqueue("B", "b1", "b", recB.listener);
      h.queue.subscribeStatus(() => h.queue.cancel("A", ["a1"]));

      await vi.advanceTimersByTimeAsync(30_000);

      expect(recA.results).toEqual([CANCELLED]);
      expect(recB.results).toEqual([okResult()]);
      expect(h.sent()).toEqual([
        ["a", 0],
        ["b", 10_100],
      ]);
    });

    it("결과 처리 안에서 같은 owner 의 다른 요청을 취소하면 그 항목은 실행되지 않고 다음 owner 는 처리된다", async () => {
      const h = createHarness([ERROR]);
      const recA2 = recorder();
      const recC = recorder();
      h.queue.enqueue("A", "a1", "a", { onSettle: () => h.queue.cancel("A", ["a2"]) });
      h.queue.enqueue("A", "a2", "b", recA2.listener);
      h.queue.enqueue("C", "c1", "c", recC.listener);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(recA2.results).toEqual([CANCELLED]);
      expect(recC.results).toEqual([okResult()]);
      expect(h.calls.map((c) => c.key)).toEqual(["a", "c"]);
    });
  });

  describe("기준 19 — 일괄·개별 요청이 같은 문자열이면 키를 공유한다", () => {
    it("같은 문자열 두 요청은 실행기를 한 번만 부르고 같은 data 를 받는다", async () => {
      const h = createHarness();
      const bulk = recorder();
      const single = recorder();
      h.queue.enqueue("A", "bulk-1", "8812345", bulk.listener);
      h.queue.enqueue("A", "single-1", "8812345", single.listener);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(h.calls).toHaveLength(1);
      expect(bulk.results).toEqual([okResult()]);
      expect(single.results).toEqual([okResult()]);
    });
  });

  describe("기준 20 — 들어온 순서(FIFO)", () => {
    it("A·B·C(상세 요청) 순서로 넣으면 그 순서로 보낸다", async () => {
      const h = createHarness();
      h.queue.enqueue("list", "r1", "a", recorder().listener);
      h.queue.enqueue("list", "r2", "b", recorder().listener);
      h.queue.enqueue("detail", "r3", "c", recorder().listener);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(h.calls.map((c) => c.key)).toEqual(["a", "b", "c"]);
    });

    it("A 가 막히면 대기 뒤 A 를 먼저 다시 보내고 B 를 보낸다", async () => {
      const h = createHarness([BLOCKED]);
      h.queue.enqueue("list", "r1", "a", recorder().listener);
      h.queue.enqueue("list", "r2", "b", recorder().listener);
      h.queue.enqueue("detail", "r3", "c", recorder().listener);

      await vi.advanceTimersByTimeAsync(30_000);

      expect(h.calls.map((c) => c.key)).toEqual(["a", "a", "b", "c"]);
    });
  });
  describe("기준 17 — 세션 · 라이선스 전환(resetGeneration)", () => {
    it("전환 뒤 같은 키워드 새 요청은 옛 진행 항목에 합쳐지지 않고 실행기를 다시 부른다", async () => {
      const h = createHarness([okStep(1), okStep(2)]);
      const recB = recorder();
      await actThenWait(() => h.queue.enqueue("A", "a1", "k", recorder().listener), 10);
      h.queue.resetGeneration();

      await actThenWait(() => h.queue.enqueue("B", "b1", "k", recB.listener), 5_000);

      expect({ sent: h.calls.map((c) => c.key), results: recB.results }).toEqual({
        sent: ["k", "k"],
        results: [okResult(2)],
      });
    });

    it("옛 진행 항목은 abort 되고 옛 진행 · 대기 항목의 대기자는 모두 CANCELLED 를 받는다", async () => {
      const h = createHarness();
      const recA = recorder();
      const recB = recorder();
      h.queue.enqueue("A", "a1", "a", recA.listener);
      h.queue.enqueue("B", "b1", "b", recB.listener);
      await vi.advanceTimersByTimeAsync(10);

      await actThenWait(() => h.queue.resetGeneration(), 5_000);

      expect({
        aborted: h.calls[0].signal.aborted,
        a: recA.results,
        b: recB.results,
        sent: h.calls.map((c) => c.key),
      }).toEqual({ aborted: true, a: [CANCELLED], b: [CANCELLED], sent: ["a"] });
    });

    it("옛 진행 항목이 늦게 성공해도 캐시에 남기지 않아 같은 키 요청은 실행기를 다시 부른다", async () => {
      const h = createHarness([okStep(1), okStep(2)]);
      const rec = recorder();
      await actThenWait(() => h.queue.enqueue("A", "a1", "k", recorder().listener), 10);
      await actThenWait(() => h.queue.resetGeneration(), 5_000);

      await actThenWait(() => h.queue.enqueue("A", "a2", "k", rec.listener), 5_000);

      expect({ calls: h.calls.length, results: rec.results }).toEqual({ calls: 2, results: [okResult(2)] });
    });
  });

  describe("기준 18 — 캐시 비우기(clearCache)", () => {
    it("보관한 성공 결과를 버려 같은 키 요청은 실행기를 다시 부른다", async () => {
      const h = createHarness([okStep(1), okStep(2)]);
      const rec = recorder();
      await actThenWait(() => h.queue.enqueue("A", "a1", "k", recorder().listener), 5_000);
      h.queue.clearCache();

      await actThenWait(() => h.queue.enqueue("A", "a2", "k", rec.listener), 5_000);

      expect({ calls: h.calls.length, results: rec.results }).toEqual({ calls: 2, results: [okResult(2)] });
    });

    it("진행 중 항목은 끊지 않고 그 결과를 대기자에게 전하되 캐시에 남기지 않는다", async () => {
      const h = createHarness([okStep(1), okStep(2)]);
      const recA = recorder();
      const recB = recorder();
      await actThenWait(() => h.queue.enqueue("A", "a1", "k", recA.listener), 10);
      await actThenWait(() => h.queue.clearCache(), 5_000);

      await actThenWait(() => h.queue.enqueue("B", "b1", "k", recB.listener), 5_000);

      expect({
        aborted: h.calls[0].signal.aborted,
        a: recA.results,
        b: recB.results,
      }).toEqual({ aborted: false, a: [okResult(1)], b: [okResult(2)] });
    });
  });
});
