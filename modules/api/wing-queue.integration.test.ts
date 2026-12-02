import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { PreMatchingSearchResponse } from "@/types";
import { createWingQueue } from "@/modules/core/wing-queue";
import {
  createWingQueueHost,
  type WingQueueHostPort,
} from "@/modules/core/wing-queue-port";
import { BACKOFF_MS } from "@/modules/core/wing-queue-config";
import {
  WING_QUEUE_PORT_NAME,
  type QueueResult,
  type WingClientMessage,
  type WingHostMessage,
  type WingOutcome,
  type WingQueueStatus,
} from "@/modules/core/wing-queue-types";
import {
  createWingQueueClient,
  type WingQueuePortLike,
} from "./wing-queue-client";

// 큐·포트 바인딩·클라이언트는 실제 인스턴스. 쿠팡윙 요청(실행기)과 확장 프로세스 경계(포트)만 대역이다.

const DATA = { nextSearchPage: 0, result: [] } as unknown as PreMatchingSearchResponse;
const OK_OUTCOME: WingOutcome = { kind: "ok", data: DATA };
const BLOCKED: WingOutcome = { kind: "blocked" };
const OK_RESULT: QueueResult = { ok: true, data: DATA };
const KEYWORD = "상품-123";

/**
 * 메모리 포트 한 쌍. 한쪽 postMessage 는 상대 onMessage 로 보낸 순서대로 마이크로태스크에서 전달된다.
 * disconnect 는 상대 쪽 onDisconnect 만 부른다(runtime.Port 와 같다).
 */
function createPortPair(tabId: number) {
  let closed = false;
  const toHost = new Set<(msg: WingClientMessage) => void>();
  const toClient = new Set<(msg: WingHostMessage) => void>();
  const hostDisconnect = new Set<() => void>();
  const clientDisconnect = new Set<() => void>();

  const deliver = <T>(listeners: Set<(msg: T) => void>, msg: T) => {
    if (closed) throw new Error("Attempting to use a disconnected port object");
    void Promise.resolve().then(() => {
      if (closed) return;
      for (const fn of [...listeners]) fn(msg);
    });
  };
  const close = (other: Set<() => void>) => {
    if (closed) return;
    closed = true;
    void Promise.resolve().then(() => {
      for (const fn of [...other]) fn();
    });
  };

  const clientPort: WingQueuePortLike = {
    postMessage: (msg) => deliver(toHost, msg),
    disconnect: () => close(hostDisconnect),
    onMessage: { addListener: (fn) => void toClient.add(fn) },
    onDisconnect: { addListener: (fn) => void clientDisconnect.add(fn) },
  };
  const hostPort: WingQueueHostPort = {
    name: WING_QUEUE_PORT_NAME,
    sender: { tab: { id: tabId } },
    postMessage: (msg) => deliver(toClient, msg),
    disconnect: () => close(clientDisconnect),
    onMessage: {
      addListener: (fn) => void toHost.add(fn),
      removeListener: (fn) => void toHost.delete(fn),
    },
    onDisconnect: {
      addListener: (fn) => void hostDisconnect.add(fn),
      removeListener: (fn) => void hostDisconnect.delete(fn),
    },
  };
  return { clientPort, hostPort };
}

/** 정해 둔 결과를 차례로 돌려주는 실행기. 다 쓰면 ok. */
function scriptedExecutor(outcomes: WingOutcome[]) {
  const script = [...outcomes];
  return vi.fn(async (_key: string, _signal: AbortSignal) => script.shift() ?? OK_OUTCOME);
}

/** background(큐 하나 + host 하나)를 만들고, 탭마다 클라이언트를 붙인다. */
function createSystem(execute: (key: string, signal: AbortSignal) => Promise<WingOutcome>) {
  const queue = createWingQueue({
    execute,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  const host = createWingQueueHost({
    queue,
    workerEpoch: "epoch-1",
    keepAlive: {
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      ping: async () => {},
    },
  });
  let nextTabId = 1;
  const addClient = () => {
    const tabId = nextTabId++;
    return createWingQueueClient({
      connect: () => {
        const { clientPort, hostPort } = createPortPair(tabId);
        host.onConnect(hostPort);
        return clientPort;
      },
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      addWindowListener: () => {},
      isVisible: () => true,
    });
  };
  return { addClient };
}

/** 결과가 났는지 동기로 볼 수 있게 감싼다. */
function track(p: Promise<QueueResult>) {
  const state: { result: QueueResult | undefined } = { result: undefined };
  void p.then((r) => {
    state.result = r;
  });
  return state;
}

/** 마이크로태스크(포트 전달)를 비우고 시간을 ms 만큼 보낸다. */
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("막힘 → 대기 → 성공 (AC5 끝까지 연결)", () => {
  it("실행기가 blocked 면 onAttempt(1) 과 대기 상태가 오고, 대기 뒤 ok 면 request 가 ok 로 끝난다", async () => {
    const execute = scriptedExecutor([BLOCKED, OK_OUTCOME]);
    const client = createSystem(execute).addClient();
    const statuses: WingQueueStatus[] = [];
    client.subscribeStatus((s) => statuses.push(s));
    const onAttempt = vi.fn();
    const startedAt = Date.now();

    const request = track(client.request(KEYWORD, { onAttempt }));
    await advance(0);

    expect(onAttempt.mock.calls).toEqual([[1]]);
    expect(statuses).toContainEqual({
      pausedUntil: startedAt + BACKOFF_MS[0],
      remaining: 1,
    });
    expect(request.result).toBeUndefined();

    await advance(BACKOFF_MS[0]);

    expect(request.result).toEqual(OK_RESULT);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});

describe("두 탭이 같은 키를 기다리다 한쪽이 중지 (AC6)", () => {
  it("중지한 쪽만 CANCELLED, 다른 쪽은 ok, 실행기는 한 번만 불린다", async () => {
    let finishExecution: (o: WingOutcome) => void = () => {};
    const execute = vi.fn(
      (_key: string, _signal: AbortSignal) =>
        new Promise<WingOutcome>((resolve) => {
          finishExecution = resolve;
        }),
    );
    const system = createSystem(execute);
    const tabA = system.addClient();
    const tabB = system.addClient();
    const a = track(tabA.request(KEYWORD));
    const b = track(tabB.request(KEYWORD));
    await advance(0);
    expect(execute).toHaveBeenCalledTimes(1);

    tabA.cancelAll();
    await advance(0);
    finishExecution(OK_OUTCOME);
    await advance(0);

    expect(a.result).toMatchObject({ ok: false, code: "CANCELLED" });
    expect(b.result).toEqual(OK_RESULT);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("막혀 재시도 중인 요청을 같은 키 새 요청이 이어받음 (상세 재요청)", () => {
  const SCRIPT = [BLOCKED, BLOCKED, OK_OUTCOME];
  /** 첫 막힘 대기 + 두 번째 막힘 대기를 지나면 성공 실행까지 끝난다. */
  const UNTIL_DONE_MS = BACKOFF_MS[0] + BACKOFF_MS[1] + 1;

  async function executionsForSingleRequest() {
    const execute = scriptedExecutor(SCRIPT);
    const client = createSystem(execute).addClient();
    const only = track(client.request(KEYWORD));
    await advance(0);
    await advance(UNTIL_DONE_MS);
    expect(only.result).toEqual(OK_RESULT);
    return execute.mock.calls.length;
  }

  it("요청 1 을 중지하면 요청 2 가 바로 onAttempt(2) 를 받고, 실행기 총 호출 수는 요청 1 만 있을 때와 같다", async () => {
    const baselineCalls = await executionsForSingleRequest();
    vi.clearAllTimers();

    const execute = scriptedExecutor(SCRIPT);
    const client = createSystem(execute).addClient();
    const signal1 = new AbortController();
    const onAttempt1 = vi.fn();
    const first = track(client.request(KEYWORD, { signal: signal1.signal, onAttempt: onAttempt1 }));
    await advance(0);
    await advance(BACKOFF_MS[0]);
    expect(onAttempt1.mock.calls).toEqual([[1], [2]]);

    const onAttempt2 = vi.fn();
    const second = track(client.request(KEYWORD, { onAttempt: onAttempt2 }));
    signal1.abort();
    await advance(0);

    expect(first.result).toMatchObject({ ok: false, code: "CANCELLED" });
    expect(onAttempt2.mock.calls).toEqual([[2]]);
    expect(second.result).toBeUndefined();

    await advance(UNTIL_DONE_MS - BACKOFF_MS[0]);

    expect(second.result).toEqual(OK_RESULT);
    expect(execute).toHaveBeenCalledTimes(baselineCalls);
  });
});
