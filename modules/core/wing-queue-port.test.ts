import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreMatchingSearchResponse } from "@/types";
import { createWingQueue } from "./wing-queue";
import {
  bindWingQueuePort,
  createWingQueueHost,
  type WingQueueHostPort,
} from "./wing-queue-port";
import {
  WING_MESSAGES,
  WING_QUEUE_PORT_NAME,
  wingFailure,
  type WingClientMessage,
  type WingHostMessage,
  type WingOutcome,
} from "./wing-queue-types";

/** 가짜 실행기가 결과를 돌려주기까지 걸리는 시간 */
const LATENCY = 100;
const EPOCH = "epoch-1";

const dataOf = (key: string) =>
  ({ nextSearchPage: 0, result: [], key }) as unknown as PreMatchingSearchResponse;
const okResult = (clientReqId: string, key: string): WingHostMessage => ({
  type: "RESULT",
  clientReqId,
  result: { ok: true, data: dataOf(key) },
});
const BLOCKED: WingOutcome = { kind: "blocked" };

/** 키별 결과 목록을 차례로 돌려주는 가짜 실행기(다 쓰면 성공). 실제로 보낸 키를 기록한다. */
function createExecutor(script: Record<string, WingOutcome[]> = {}) {
  const calls: string[] = [];
  const execute = (key: string): Promise<WingOutcome> => {
    calls.push(key);
    const outcome = script[key]?.shift() ?? { kind: "ok", data: dataOf(key) };
    return new Promise((resolve) => setTimeout(() => resolve(outcome), LATENCY));
  };
  return { execute, calls };
}

function createRealQueue(execute: (key: string) => Promise<WingOutcome>) {
  return createWingQueue({
    execute,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
}

type FakePortOptions = {
  name?: string;
  tabId?: number;
  /** 이 종류의 메시지를 보내면 postMessage 가 throw 한다. */
  throwOn?: WingHostMessage["type"];
};

/** content 쪽 끝을 흉내 내는 가짜 포트 */
function createFakePort({ name = WING_QUEUE_PORT_NAME, tabId, throwOn }: FakePortOptions = {}) {
  const sent: WingHostMessage[] = [];
  const messageListeners = new Set<(msg: WingClientMessage) => void>();
  const disconnectListeners = new Set<() => void>();
  let disconnectCalls = 0;
  const port: WingQueueHostPort = {
    name,
    sender: tabId === undefined ? undefined : { tab: { id: tabId } },
    postMessage(msg) {
      if (msg.type === throwOn) throw new Error("포트 전송 실패");
      sent.push(msg);
    },
    disconnect() {
      disconnectCalls += 1;
    },
    onMessage: {
      addListener: (fn) => void messageListeners.add(fn),
      removeListener: (fn) => void messageListeners.delete(fn),
    },
    onDisconnect: {
      addListener: (fn) => void disconnectListeners.add(fn),
      removeListener: (fn) => void disconnectListeners.delete(fn),
    },
  };
  return {
    port,
    sent,
    /** content 가 보낸 메시지가 도착한다. */
    receive(msg: WingClientMessage) {
      for (const fn of [...messageListeners]) fn(msg);
    },
    /** content 쪽에서 연결이 끊긴다. */
    dropConnection() {
      for (const fn of [...disconnectListeners]) fn();
    },
    disconnectCalls: () => disconnectCalls,
    results: () => sent.filter((msg) => msg.type === "RESULT"),
  };
}

/** host 의 keep-alive 타이머를 세는 가짜 */
function createFakeKeepAlive() {
  const active = new Set<number>();
  let seq = 0;
  return {
    deps: {
      setInterval: () => {
        seq += 1;
        active.add(seq);
        return seq;
      },
      clearInterval: (handle: unknown) => {
        active.delete(handle as number);
      },
      ping: () => Promise.resolve(),
    },
    activeCount: () => active.size,
  };
}

const enqueue = (clientReqId: string, keyword: string): WingClientMessage => ({
  type: "ENQUEUE",
  clientReqId,
  keyword,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("포트 배선", () => {
  function setup(script: Record<string, WingOutcome[]> = {}, options: { a?: FakePortOptions } = {}) {
    const executor = createExecutor(script);
    const queue = createRealQueue(executor.execute);
    const a = createFakePort(options.a);
    const b = createFakePort();
    bindWingQueuePort(queue, a.port, "owner-a", EPOCH);
    bindWingQueuePort(queue, b.port, "owner-b", EPOCH);
    return { executor, a, b };
  }

  describe("기준 1 — ENQUEUE 결과", () => {
    it("요청한 키워드의 결과가 RESULT 로 돌아온다", async () => {
      const { a } = setup();
      a.receive(enqueue("r1", "k1"));

      await vi.advanceTimersByTimeAsync(LATENCY);

      expect(a.results()).toEqual([okResult("r1", "k1")]);
    });
  });

  describe("기준 2 — 막힘 알림", () => {
    it("막힌 포트에는 ATTEMPT·대기 STATUS 가, 다른 포트에는 자기 STATUS 만 간다", async () => {
      const { a, b } = setup({ k1: [BLOCKED] });
      a.receive(enqueue("r1", "k1"));
      a.receive(enqueue("r2", "k2"));
      b.receive(enqueue("r3", "k3"));

      await vi.advanceTimersByTimeAsync(LATENCY);

      // 시각 100 에 막힘 → 첫 대기 10초 → pausedUntil 10_100
      expect(a.sent).toContainEqual({ type: "ATTEMPT", clientReqId: "r1", attempt: 1 });
      expect(a.sent.at(-1)).toEqual({ type: "STATUS", pausedUntil: 10_100, remaining: 2 });
      expect(b.sent).toEqual([
        { type: "STATUS", pausedUntil: null, remaining: 1 },
        { type: "STATUS", pausedUntil: 10_100, remaining: 1 },
      ]);
    });
  });

  describe("기준 3 — CANCEL", () => {
    it("취소한 owner 의 그 요청만 끝나고 같은 키를 기다리는 다른 owner 는 결과를 받는다", async () => {
      const { a, b } = setup();
      a.receive(enqueue("r1", "k1"));
      a.receive(enqueue("r2", "k2"));
      b.receive(enqueue("r3", "k2"));

      a.receive({ type: "CANCEL", clientReqIds: ["r2"] });
      await vi.advanceTimersByTimeAsync(5_000);

      expect(a.results()).toEqual([
        { type: "RESULT", clientReqId: "r2", result: wingFailure("CANCELLED", WING_MESSAGES.CANCELLED) },
        okResult("r1", "k1"),
      ]);
      expect(b.results()).toEqual([okResult("r3", "k2")]);
    });
  });

  describe("기준 4 — PING", () => {
    it("PONG 은 seq·workerEpoch 와 그 owner 의 아직 안 끝난 요청만 담는다", async () => {
      const { a, b } = setup();
      a.receive(enqueue("r1", "k1"));
      a.receive(enqueue("r2", "k2"));
      b.receive(enqueue("r3", "k3"));
      await vi.advanceTimersByTimeAsync(LATENCY);

      a.receive({ type: "PING", seq: 7 });

      expect(a.sent.at(-1)).toEqual({ type: "PONG", seq: 7, workerEpoch: EPOCH, pending: ["r2"] });
    });
  });

  describe("기준 5 — 끊긴 뒤", () => {
    it("늦은 정산·상태 알림이 와도 보내지 않고 그 owner 의 대기 요청은 실행되지 않는다", async () => {
      const { executor, a, b } = setup();
      a.receive(enqueue("r1", "k1"));
      a.receive(enqueue("r2", "k2"));
      b.receive(enqueue("r3", "k1"));
      await vi.advanceTimersByTimeAsync(LATENCY / 2);
      const sentBeforeDrop = [...a.sent];

      a.dropConnection();
      await vi.advanceTimersByTimeAsync(5_000);

      expect(a.sent).toEqual(sentBeforeDrop);
      expect(executor.calls).toEqual(["k1"]);
      expect(b.results()).toEqual([okResult("r3", "k1")]);
    });

    it("끊긴 뒤 들어온 메시지는 처리하지 않는다", async () => {
      const { executor, a } = setup();
      a.dropConnection();

      a.receive(enqueue("r1", "k1"));
      await vi.advanceTimersByTimeAsync(5_000);

      expect([a.sent, executor.calls]).toEqual([[], []]);
    });
  });

  describe("기준 6 — 전송 실패", () => {
    it.each(["RESULT", "ATTEMPT", "STATUS", "PONG"] as const)(
      "%s 전송이 throw 하면 그 포트만 끊기고 다른 포트는 결과를 받으며 큐는 다음으로 간다",
      async (failingType) => {
        const { executor, a, b } = setup({ k1: [BLOCKED] }, { a: { throwOn: failingType } });
        a.receive(enqueue("r1", "k1"));
        b.receive(enqueue("r2", "k1"));
        b.receive(enqueue("r3", "k2"));
        a.receive({ type: "PING", seq: 1 });

        await vi.advanceTimersByTimeAsync(15_000);

        expect(a.disconnectCalls()).toBe(1);
        expect(b.results()).toEqual([okResult("r2", "k1"), okResult("r3", "k2")]);
        expect(executor.calls).toEqual(["k1", "k1", "k2"]);
      },
    );

    it("끊기는 마이크로태스크 뒤에 일어난다", async () => {
      const { a } = setup({}, { a: { throwOn: "PONG" } });
      a.receive({ type: "PING", seq: 1 });
      const callsRightAfterThrow = a.disconnectCalls();

      await Promise.resolve();

      expect([callsRightAfterThrow, a.disconnectCalls()]).toEqual([0, 1]);
    });
  });
});

describe("기준 8 — host", () => {
  function setup() {
    const executor = createExecutor();
    const queue = createRealQueue(executor.execute);
    const keepAlive = createFakeKeepAlive();
    const host = createWingQueueHost({ queue, workerEpoch: EPOCH, keepAlive: keepAlive.deps });
    const connect = (options: FakePortOptions = {}) => {
      const fake = createFakePort(options);
      host.onConnect(fake.port);
      return fake;
    };
    return { executor, keepAlive, connect };
  }

  it("이름이 wing-queue 가 아닌 포트는 무시한다", async () => {
    const { executor, connect } = setup();
    const other = connect({ name: "other", tabId: 1 });

    other.receive(enqueue("r1", "k1"));
    await vi.advanceTimersByTimeAsync(5_000);

    expect([other.sent, executor.calls]).toEqual([[], []]);
  });

  it("같은 탭의 두 포트는 owner 가 다르다", () => {
    const { connect } = setup();
    const first = connect({ tabId: 5 });
    const second = connect({ tabId: 5 });
    first.receive(enqueue("r1", "k1"));

    second.receive({ type: "PING", seq: 1 });

    expect(second.sent.at(-1)).toEqual({ type: "PONG", seq: 1, workerEpoch: EPOCH, pending: [] });
  });

  it("옛 포트가 끊겨도 같은 탭 새 포트의 대기자는 남는다", async () => {
    const { connect } = setup();
    const oldPort = connect({ tabId: 5 });
    const newPort = connect({ tabId: 5 });
    oldPort.receive(enqueue("r1", "k1"));
    newPort.receive(enqueue("r1", "k1"));

    oldPort.dropConnection();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(newPort.results()).toEqual([okResult("r1", "k1")]);
  });

  it("두 포트가 같은 키를 요청하면 실행기는 한 번만 불린다", async () => {
    const { executor, connect } = setup();
    const first = connect({ tabId: 1 });
    const second = connect({ tabId: 2 });
    first.receive(enqueue("r1", "k1"));

    second.receive(enqueue("r2", "k1"));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(executor.calls).toEqual(["k1"]);
    expect([first.results(), second.results()]).toEqual([
      [okResult("r1", "k1")],
      [okResult("r2", "k1")],
    ]);
  });

  it("첫 ENQUEUE 뒤 keep-alive 가 켜지고 마지막 정산 뒤 꺼진다", async () => {
    const { keepAlive, connect } = setup();
    const port = connect({ tabId: 1 });
    const beforeEnqueue = keepAlive.activeCount();

    port.receive(enqueue("r1", "k1"));
    const afterEnqueue = keepAlive.activeCount();
    await vi.advanceTimersByTimeAsync(5_000);

    expect([beforeEnqueue, afterEnqueue, keepAlive.activeCount()]).toEqual([0, 1, 0]);
  });
});
