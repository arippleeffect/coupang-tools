import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createWingQueueClient,
  type WingQueuePortLike,
  type WingWindowEvent,
} from "./wing-queue-client";
import type {
  QueueResult,
  WingClientMessage,
  WingHostMessage,
  WingQueueStatus,
} from "@/modules/core/wing-queue-types";

const OK: QueueResult = { ok: true, data: { result: [] } as any };
const DISCONNECTED = { ok: false, code: "QUEUE_DISCONNECTED" };
const CANCELLED = { ok: false, code: "CANCELLED" };

// 포트는 확장 프로세스 경계(비관리 의존성)라 대역으로 둔다.
type FakePort = WingQueuePortLike & {
  sent: WingClientMessage[];
  disconnected: boolean;
  throwOn: Set<WingClientMessage["type"]>;
  syncDisconnect: boolean;
  onPost?: (msg: WingClientMessage) => void;
  emit(msg: WingHostMessage): void;
  emitDisconnect(): void;
};

function createFakePort(): FakePort {
  const messageListeners: Array<(msg: WingHostMessage) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const port: FakePort = {
    sent: [],
    disconnected: false,
    throwOn: new Set(),
    syncDisconnect: false,
    postMessage(msg) {
      if (port.throwOn.has(msg.type)) {
        throw new Error("Extension context invalidated.");
      }
      port.sent.push(msg);
      port.onPost?.(msg);
    },
    disconnect() {
      port.disconnected = true;
      if (port.syncDisconnect) port.emitDisconnect();
    },
    onMessage: { addListener: (fn) => messageListeners.push(fn) },
    onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
    emit: (msg) => messageListeners.forEach((fn) => fn(msg)),
    emitDisconnect: () => disconnectListeners.forEach((fn) => fn()),
  };
  return port;
}

function setup() {
  const ports: FakePort[] = [];
  const windowListeners = new Map<WingWindowEvent, Array<() => void>>();
  const env = {
    visible: true,
    connectError: null as Error | null,
    onConnect: undefined as ((port: FakePort) => void) | undefined,
  };
  const statuses: WingQueueStatus[] = [];
  const client = createWingQueueClient({
    connect: () => {
      if (env.connectError) throw env.connectError;
      const port = createFakePort();
      ports.push(port);
      env.onConnect?.(port);
      return port;
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    addWindowListener: (type, fn) => {
      windowListeners.set(type, [...(windowListeners.get(type) ?? []), fn]);
    },
    isVisible: () => env.visible,
  });
  client.subscribeStatus((s) => statuses.push(s));
  const fire = (type: WingWindowEvent) =>
    (windowListeners.get(type) ?? []).forEach((fn) => fn());
  return { client, ports, env, statuses, fire };
}

function track(p: Promise<QueueResult>) {
  const box: { result?: QueueResult } = {};
  void p.then((r) => {
    box.result = r;
  });
  return box;
}

const flush = () => vi.advanceTimersByTimeAsync(0);

function enqueueIds(port: FakePort): string[] {
  return port.sent.flatMap((m) => (m.type === "ENQUEUE" ? [m.clientReqId] : []));
}

function pingSeqs(port: FakePort): number[] {
  return port.sent.flatMap((m) => (m.type === "PING" ? [m.seq] : []));
}

function cancels(port: FakePort): string[][] {
  return port.sent.flatMap((m) => (m.type === "CANCEL" ? [m.clientReqIds] : []));
}

function answerLastPing(port: FakePort, pending: string[], workerEpoch = "e1") {
  const seq = pingSeqs(port).at(-1)!;
  port.emit({ type: "PONG", seq, workerEpoch, pending });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("기준 1 — 연결 재사용·결과·시도 알림", () => {
  it("첫 요청 때만 포트를 열고 다음 요청은 같은 포트로 보낸다", async () => {
    const { client, ports } = setup();
    void client.request("a");

    void client.request("b");

    expect(ports).toHaveLength(1);
    expect(
      ports[0].sent.flatMap((m) => (m.type === "ENQUEUE" ? [m.keyword] : [])),
    ).toEqual(["a", "b"]);
  });

  it("연결 직후 ENQUEUE 에 동기로 돌아온 RESULT 도 받는다", async () => {
    const { client, env } = setup();
    env.onConnect = (port) => {
      port.onPost = (msg) =>
        msg.type === "ENQUEUE" &&
        port.emit({ type: "RESULT", clientReqId: msg.clientReqId, result: OK });
    };

    const result = await client.request("a");

    expect(result).toEqual(OK);
  });

  it("ATTEMPT 가 오면 onAttempt 에 시도 번호를 넘긴다", async () => {
    const { client, ports } = setup();
    const attempts: number[] = [];
    void client.request("a", { onAttempt: (n) => attempts.push(n) });
    const [id] = enqueueIds(ports[0]);

    ports[0].emit({ type: "ATTEMPT", clientReqId: id, attempt: 2 });

    expect(attempts).toEqual([2]);
  });

  it("같은 clientReqId 의 두 번째 RESULT 는 무시된다", async () => {
    const { client, ports } = setup();
    const box = track(client.request("a"));
    const [id] = enqueueIds(ports[0]);
    ports[0].emit({ type: "RESULT", clientReqId: id, result: OK });

    ports[0].emit({
      type: "RESULT",
      clientReqId: id,
      result: { ok: false, code: "RATE_LIMITED", message: "x", error: "x" },
    });
    await flush();

    expect(box.result).toEqual(OK);
  });

  it("끝난 요청에 늦게 온 ATTEMPT 는 onAttempt 를 부르지 않는다", () => {
    const { client, ports } = setup();
    const attempts: number[] = [];
    void client.request("a", { onAttempt: (n) => attempts.push(n) });
    const [id] = enqueueIds(ports[0]);
    ports[0].emit({ type: "RESULT", clientReqId: id, result: OK });

    ports[0].emit({ type: "ATTEMPT", clientReqId: id, attempt: 3 });

    expect(attempts).toEqual([]);
  });
});

describe("기준 2 — PING 시점·workerEpoch", () => {
  it("대기 요청이 0→1 이 되면 포트로 나간 메시지 순서가 정확히 ENQUEUE → PING 이다", () => {
    const { client, ports } = setup();

    void client.request("a");

    expect(ports[0].sent.map((m) => m.type)).toEqual(["ENQUEUE", "PING"]);
  });

  it("대기 요청이 있는 동안 20초마다 PING 을 보낸다", async () => {
    const { client, ports } = setup();
    void client.request("a");
    const [id] = enqueueIds(ports[0]);
    answerLastPing(ports[0], [id]);
    await vi.advanceTimersByTimeAsync(20_000);
    answerLastPing(ports[0], [id]);

    await vi.advanceTimersByTimeAsync(20_000);

    expect(pingSeqs(ports[0])).toHaveLength(3);
  });

  it("대기 요청이 0 이 되면 PING 을 멈춘다", async () => {
    const { client, ports } = setup();
    void client.request("a");
    const [id] = enqueueIds(ports[0]);
    ports[0].emit({ type: "RESULT", clientReqId: id, result: OK });

    await vi.advanceTimersByTimeAsync(60_000);

    expect(pingSeqs(ports[0])).toHaveLength(1);
  });

  it.each([
    ["pageshow", true],
    ["visibilitychange", true],
  ] as const)("대기 요청이 있을 때 %s(보임) 이면 즉시 PING 을 1번 보낸다", (event, visible) => {
    const { client, ports, env, fire } = setup();
    void client.request("a");
    env.visible = visible;

    fire(event);

    expect(pingSeqs(ports[0])).toHaveLength(2);
  });

  it("visibilitychange 로 숨김이 되면 PING 을 보내지 않는다", () => {
    const { client, ports, env, fire } = setup();
    void client.request("a");
    env.visible = false;

    fire("visibilitychange");

    expect(pingSeqs(ports[0])).toHaveLength(1);
  });

  it("대기 요청이 없으면 pageshow 에 PING 을 보내지 않는다", () => {
    const { client, ports, fire } = setup();
    void client.request("a");
    const [id] = enqueueIds(ports[0]);
    ports[0].emit({ type: "RESULT", clientReqId: id, result: OK });

    fire("pageshow");

    expect(pingSeqs(ports[0])).toHaveLength(1);
  });

  it("같은 연결에서 PONG.workerEpoch 가 바뀌면 대기 요청이 모두 QUEUE_DISCONNECTED 로 끝난다", async () => {
    const { client, ports, fire } = setup();
    const a = track(client.request("a"));
    const b = track(client.request("b"));
    const ids = enqueueIds(ports[0]);
    answerLastPing(ports[0], ids, "e1");
    fire("pageshow");

    answerLastPing(ports[0], ids, "e2");
    await flush();

    expect(a.result).toMatchObject(DISCONNECTED);
    expect(b.result).toMatchObject(DISCONNECTED);
  });
});

describe("기준 3 — PONG 의 pending 대조", () => {
  it("PING 전에 보낸 요청이 pending 에 없으면 QUEUE_DISCONNECTED 로 끝난다", async () => {
    const { client, ports } = setup();
    const a = track(client.request("a"));

    answerLastPing(ports[0], []);
    await flush();

    expect(a.result).toMatchObject(DISCONNECTED);
  });

  it("PING 뒤에 보낸 요청은 그 PONG 의 pending 에 없어도 끝나지 않는다", async () => {
    const { client, ports } = setup();
    void client.request("a");
    const b = track(client.request("b"));
    const [idA] = enqueueIds(ports[0]);

    answerLastPing(ports[0], [idA]);
    await flush();

    expect(b.result).toBeUndefined();
  });

  it("seq 가 다른 PONG 은 무시된다", async () => {
    const { client, ports } = setup();
    const a = track(client.request("a"));
    const seq = pingSeqs(ports[0]).at(-1)!;

    ports[0].emit({ type: "PONG", seq: seq + 100, workerEpoch: "e1", pending: [] });
    await flush();

    expect(a.result).toBeUndefined();
  });
});

describe("기준 4 — 주기 PONG 누락", () => {
  it("주기 틱 PONG 이 2번 연속 빠지면 포트를 끊고 대기 요청을 모두 QUEUE_DISCONNECTED 로 끝낸다", async () => {
    const { client, ports } = setup();
    const a = track(client.request("a"));
    const b = track(client.request("b"));
    answerLastPing(ports[0], enqueueIds(ports[0]));

    await vi.advanceTimersByTimeAsync(60_000);

    expect(ports[0].disconnected).toBe(true);
    expect(a.result).toMatchObject(DISCONNECTED);
    expect(b.result).toMatchObject(DISCONNECTED);
  });

  it("주기 틱 PONG 이 1번만 빠졌으면 끊지 않는다", async () => {
    const { client, ports } = setup();
    const a = track(client.request("a"));
    answerLastPing(ports[0], enqueueIds(ports[0]));

    await vi.advanceTimersByTimeAsync(40_000);

    expect(ports[0].disconnected).toBe(false);
    expect(a.result).toBeUndefined();
  });

  it("주기 틱 누락 1번 뒤 PONG 이 오면 누락 셈이 0 으로 돌아가 다시 1번 빠져도 끊지 않는다", async () => {
    const { client, ports } = setup();
    const a = track(client.request("a"));
    const ids = enqueueIds(ports[0]);
    answerLastPing(ports[0], ids);
    await vi.advanceTimersByTimeAsync(40_000);
    answerLastPing(ports[0], ids);

    await vi.advanceTimersByTimeAsync(40_000);

    expect(ports[0].disconnected).toBe(false);
    expect(a.result).toBeUndefined();
  });

  it("즉시 PING 이 응답 전에 3번 이어져도 끊김으로 보지 않는다", async () => {
    const { client, ports, fire } = setup();
    const a = track(client.request("a"));
    fire("pageshow");
    fire("visibilitychange");

    await vi.advanceTimersByTimeAsync(40_000);

    expect(ports[0].disconnected).toBe(false);
    expect(a.result).toBeUndefined();
  });

  it("응답 없는 연결에서 19초마다 즉시 PING 이 나가도 주기 틱 PONG 이 2번 빠지면 끊는다", async () => {
    const { client, ports, fire } = setup();
    const a = track(client.request("a"));
    setInterval(() => fire("visibilitychange"), 19_000);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(ports[0].disconnected).toBe(true);
    expect(a.result).toMatchObject(DISCONNECTED);
  });

  it("대기 요청이 0 이 됐다가 새로 생기면 이전 묶음의 주기 PONG 누락을 물려받지 않는다", async () => {
    const { client, ports } = setup();
    void client.request("a");
    const [idA] = enqueueIds(ports[0]);
    answerLastPing(ports[0], [idA]);
    await vi.advanceTimersByTimeAsync(40_000);
    ports[0].emit({ type: "RESULT", clientReqId: idA, result: OK });
    const b = track(client.request("b"));

    await vi.advanceTimersByTimeAsync(40_000);

    expect(ports[0].disconnected).toBe(false);
    expect(b.result).toBeUndefined();
  });

  it("port.disconnect() 가 동기로 onDisconnect 를 불러도 정산과 상태 알림은 한 번이다", async () => {
    const { client, ports, statuses } = setup();
    const a = track(client.request("a"));
    ports[0].syncDisconnect = true;
    answerLastPing(ports[0], enqueueIds(ports[0]));

    await vi.advanceTimersByTimeAsync(60_000);

    expect(a.result).toMatchObject(DISCONNECTED);
    expect(statuses).toEqual([{ pausedUntil: null, remaining: 0 }]);
  });
});

describe("기준 5 — onDisconnect 와 옛 포트", () => {
  it("onDisconnect 가 오면 대기 요청이 모두 QUEUE_DISCONNECTED 로 끝난다", async () => {
    const { client, ports } = setup();
    const a = track(client.request("a"));
    const b = track(client.request("b"));

    ports[0].emitDisconnect();
    await flush();

    expect(a.result).toMatchObject(DISCONNECTED);
    expect(b.result).toMatchObject(DISCONNECTED);
  });

  it("끊긴 뒤 다음 요청은 새 포트로 보낸다", () => {
    const { client, ports } = setup();
    void client.request("a");
    ports[0].emitDisconnect();

    void client.request("b");

    expect(ports).toHaveLength(2);
    expect(ports[1].sent.map((m) => m.type)).toContain("ENQUEUE");
  });

  it.each([
    ["RESULT", (old: FakePort, idC: string) =>
      old.emit({ type: "RESULT", clientReqId: idC, result: OK })],
    ["ATTEMPT", (old: FakePort, idC: string) =>
      old.emit({ type: "ATTEMPT", clientReqId: idC, attempt: 2 })],
    ["PONG", (old: FakePort, _idC: string, seq: number) =>
      old.emit({ type: "PONG", seq, workerEpoch: "old-epoch", pending: [] })],
    ["STATUS", (old: FakePort) =>
      old.emit({ type: "STATUS", pausedUntil: 999, remaining: 3 })],
    ["onDisconnect", (old: FakePort) => old.emitDisconnect()],
  ] as const)("새 연결 뒤 도착한 옛 포트의 %s 는 새 요청과 상태 구독에 영향이 없다", async (_name, deliver) => {
    const { client, ports, statuses } = setup();
    void client.request("a");
    ports[0].emitDisconnect();
    const attempts: number[] = [];
    const c = track(client.request("c", { onAttempt: (n) => attempts.push(n) }));
    const [idC] = enqueueIds(ports[1]);
    const newPortSeq = pingSeqs(ports[1]).at(-1)!;

    deliver(ports[0], idC, newPortSeq);
    await flush();

    expect(c.result).toBeUndefined();
    expect(attempts).toEqual([]);
    expect(ports[1].disconnected).toBe(false);
    expect(statuses).toEqual([{ pausedUntil: null, remaining: 0 }]);
  });

  it("현재 포트의 STATUS 는 상태 구독자에게 전달된다", () => {
    const { client, ports, statuses } = setup();
    void client.request("a");

    ports[0].emit({ type: "STATUS", pausedUntil: 1234, remaining: 5 });

    expect(statuses).toEqual([{ pausedUntil: 1234, remaining: 5 }]);
  });

  it("한도 대기의 STATUS 는 대기 사유까지 상태 구독자에게 전달된다", () => {
    const { client, ports, statuses } = setup();
    void client.request("a");

    ports[0].emit({ type: "STATUS", pausedUntil: 1234, remaining: 5, waitReason: "limit" });

    expect(statuses).toEqual([{ pausedUntil: 1234, remaining: 5, waitReason: "limit" }]);
  });
});

describe("기준 6 — 전송 실패", () => {
  it("A 가 대기 중일 때 B 의 ENQUEUE 전송이 throw 하면 A·B 모두 QUEUE_DISCONNECTED", async () => {
    const { client, ports } = setup();
    const a = track(client.request("a"));
    ports[0].throwOn.add("ENQUEUE");

    const b = track(client.request("b"));
    await flush();

    expect(a.result).toMatchObject(DISCONNECTED);
    expect(b.result).toMatchObject(DISCONNECTED);
  });

  it("PING 전송이 throw 하면 대기 요청이 QUEUE_DISCONNECTED", async () => {
    const { client, ports, fire } = setup();
    const a = track(client.request("a"));
    ports[0].throwOn.add("PING");

    fire("pageshow");
    await flush();

    expect(a.result).toMatchObject(DISCONNECTED);
  });

  it("CANCEL 전송이 throw 하면 취소한 요청은 CANCELLED, 나머지는 QUEUE_DISCONNECTED", async () => {
    const { client, ports } = setup();
    const controller = new AbortController();
    const a = track(client.request("a", { signal: controller.signal }));
    const b = track(client.request("b"));
    ports[0].throwOn.add("CANCEL");

    controller.abort();
    await flush();

    expect(a.result).toMatchObject(CANCELLED);
    expect(b.result).toMatchObject(DISCONNECTED);
  });

  it("connect 가 throw 하면 그 요청은 QUEUE_DISCONNECTED", async () => {
    const { client, env } = setup();
    env.connectError = new Error("Extension context invalidated.");

    const result = await client.request("a");

    expect(result).toMatchObject(DISCONNECTED);
  });
});

describe("기준 7 — pagehide", () => {
  it("pagehide 면 포트를 끊고 대기 요청을 QUEUE_DISCONNECTED 로 끝낸다", async () => {
    const { client, ports, fire } = setup();
    const a = track(client.request("a"));

    fire("pagehide");
    await flush();

    expect(ports[0].disconnected).toBe(true);
    expect(a.result).toMatchObject(DISCONNECTED);
  });

  it("pagehide 뒤 요청은 새 포트로 연결한다", () => {
    const { client, ports, fire } = setup();
    void client.request("a");
    fire("pagehide");

    void client.request("b");

    expect(ports).toHaveLength(2);
    expect(enqueueIds(ports[1])).toHaveLength(1);
  });
});

describe("기준 7 — pagehide (창 리스너 중복 등록 없음)", () => {
  it("pagehide 뒤 재연결한 포트에서 pageshow 를 받으면 PING 이 즉시 1 + pageshow 1 로 정확히 2개다", () => {
    const { client, ports, fire } = setup();
    void client.request("a");
    fire("pagehide");
    void client.request("b");

    fire("pageshow");

    expect(pingSeqs(ports[1])).toHaveLength(2);
  });
});

describe("기준 8 — 취소", () => {
  it("signal.abort() 면 그 요청이 즉시 CANCELLED 로 끝나고 CANCEL 이 나간다", async () => {
    const { client, ports } = setup();
    const controller = new AbortController();
    const a = track(client.request("a", { signal: controller.signal }));
    const [id] = enqueueIds(ports[0]);

    controller.abort();
    await flush();

    expect(a.result).toMatchObject(CANCELLED);
    expect(cancels(ports[0])).toEqual([[id]]);
  });

  it("취소 뒤 도착한 그 요청의 성공 RESULT 는 무시된다", async () => {
    const { client, ports } = setup();
    const controller = new AbortController();
    const a = track(client.request("a", { signal: controller.signal }));
    const [id] = enqueueIds(ports[0]);
    controller.abort();

    ports[0].emit({ type: "RESULT", clientReqId: id, result: OK });
    await flush();

    expect(a.result).toMatchObject(CANCELLED);
  });

  it("이미 abort 된 signal 이면 보내지 않고 CANCELLED", async () => {
    const { client, ports } = setup();
    const controller = new AbortController();
    controller.abort();

    const result = await client.request("a", { signal: controller.signal });

    expect(result).toMatchObject(CANCELLED);
    expect(ports).toHaveLength(0);
  });

  it("RESULT 로 정산된 요청은 그 뒤 abort 해도 CANCEL 을 보내지 않는다", () => {
    const { client, ports } = setup();
    const controller = new AbortController();
    void client.request("a", { signal: controller.signal });
    const [id] = enqueueIds(ports[0]);
    ports[0].emit({ type: "RESULT", clientReqId: id, result: OK });

    controller.abort();

    expect(cancels(ports[0])).toEqual([]);
  });

  it("RESULT 로 정산되면 signal 에 걸었던 abort 리스너를 해제한다", () => {
    const { client, ports } = setup();
    const controller = new AbortController();
    const added = vi.spyOn(controller.signal, "addEventListener");
    const removed = vi.spyOn(controller.signal, "removeEventListener");
    void client.request("a", { signal: controller.signal });
    const [id] = enqueueIds(ports[0]);
    const listener = added.mock.calls[0][1];

    ports[0].emit({ type: "RESULT", clientReqId: id, result: OK });

    expect(removed.mock.calls.map(([type, fn]) => [type, fn])).toContainEqual([
      "abort",
      listener,
    ]);
  });

  it("대기 요청이 없을 때 cancelAll 은 CANCEL 을 보내지 않는다", () => {
    const { client, ports } = setup();
    void client.request("a");
    const [id] = enqueueIds(ports[0]);
    ports[0].emit({ type: "RESULT", clientReqId: id, result: OK });

    client.cancelAll();

    expect(cancels(ports[0])).toEqual([]);
  });

  it("cancelAll 이면 모든 대기 요청이 즉시 CANCELLED 로 끝나고 CANCEL 이 1번 나간다", async () => {
    const { client, ports } = setup();
    const a = track(client.request("a"));
    const b = track(client.request("b"));
    const ids = enqueueIds(ports[0]);

    client.cancelAll();
    await flush();

    expect(a.result).toMatchObject(CANCELLED);
    expect(b.result).toMatchObject(CANCELLED);
    expect(cancels(ports[0])).toEqual([ids]);
  });
});

describe("기준 9 — import 시점에 전역을 읽지 않음", () => {
  it("전역 browser 없이 모듈 import 가 성공한다", async () => {
    vi.resetModules();
    vi.stubGlobal("browser", undefined);

    const mod = await import("./wing-queue-client");

    expect(mod.wingQueueClient).toBeDefined();
    vi.unstubAllGlobals();
  });
});
