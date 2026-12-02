import {
  WING_MESSAGES,
  WING_QUEUE_PORT_NAME,
  wingFailure,
  type QueueResult,
  type WingClientMessage,
  type WingHostMessage,
  type WingQueueStatus,
} from "@/modules/core/wing-queue-types";
import {
  KEEP_ALIVE_MS,
  MISSED_PONG_LIMIT,
} from "@/modules/core/wing-queue-config";

/** content 가 쓰는 runtime Port 의 최소 꼴 */
export type WingQueuePortLike = {
  postMessage(msg: WingClientMessage): void;
  disconnect(): void;
  onMessage: { addListener(fn: (msg: WingHostMessage) => void): void };
  onDisconnect: { addListener(fn: () => void): void };
};

export type WingWindowEvent = "pagehide" | "pageshow" | "visibilitychange";

type WingQueueClientDeps = {
  connect: () => WingQueuePortLike;
  /** 한 번 울리는 타이머(setTimeout 꼴) */
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  addWindowListener: (type: WingWindowEvent, listener: () => void) => void;
  isVisible: () => boolean;
};

export type WingRequestOptions = {
  onAttempt?: (attempt: number) => void;
  signal?: AbortSignal;
};

export type WingQueueClient = {
  request(keyword: string, opts?: WingRequestOptions): Promise<QueueResult>;
  cancelAll(): void;
  subscribeStatus(fn: (s: WingQueueStatus) => void): () => void;
};

type Connection = {
  port: WingQueuePortLike;
  generation: number;
  open: boolean;
  workerEpoch: string | null;
  /** 마지막으로 보낸 PING(즉시·주기)의 seq. 그 PONG 을 받으면 null */
  awaitingSeq: number | null;
  /** 아직 PONG 을 못 받은 주기 PING 의 seq. 즉시 PING 이 덮어쓰지 않는다 */
  periodicSeq: number | null;
  periodicSentAt: number;
  missed: number;
};

type PendingEntry = {
  resolve: (r: QueueResult) => void;
  onAttempt?: (attempt: number) => void;
  generation: number;
  /** ENQUEUE 를 보낸 시점의 다음 PING 번호. 전송 전이면 null */
  sentBeforeSeq: number | null;
  detachAbort: () => void;
};

const cancelled = () => wingFailure("CANCELLED", WING_MESSAGES.CANCELLED);
const disconnected = () =>
  wingFailure("QUEUE_DISCONNECTED", WING_MESSAGES.QUEUE_DISCONNECTED);

export function createWingQueueClient(
  deps: WingQueueClientDeps,
): WingQueueClient {
  const pending = new Map<string, PendingEntry>();
  const statusListeners = new Set<(s: WingQueueStatus) => void>();
  let current: Connection | null = null;
  let generation = 0;
  let nextSeq = 1;
  let nextReqId = 1;
  let timer: unknown = null;
  let windowListenersAdded = false;

  const notifyStatus = (s: WingQueueStatus) =>
    statusListeners.forEach((fn) => fn(s));

  function stopTimer() {
    if (timer === null) return;
    deps.clearTimer(timer);
    timer = null;
  }

  function startTimer() {
    if (timer !== null) return;
    timer = deps.setTimer(onPeriodicTick, KEEP_ALIVE_MS);
  }

  function settle(id: string, result: QueueResult) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    entry.detachAbort();
    if (pending.size === 0) {
      stopTimer();
      // 다음 대기 묶음이 이전 묶음의 누락 셈을 물려받지 않게 한다.
      if (current) {
        current.missed = 0;
        current.periodicSeq = null;
      }
    }
    entry.resolve(result);
  }

  function disconnectGeneration(conn: Connection) {
    if (conn !== current) return;
    current = null;
    if (conn.open) {
      conn.open = false;
      try {
        conn.port.disconnect();
      } catch {
        // 이미 끊긴 포트
      }
    }
    for (const [id, entry] of pending) {
      if (entry.generation === conn.generation) settle(id, disconnected());
    }
    notifyStatus({ pausedUntil: null, remaining: 0 });
  }

  /** 어떤 전송이든 throw 하면 그 세대 전체를 끊김 처리한다. */
  function send(conn: Connection, msg: WingClientMessage): boolean {
    if (conn !== current) return false;
    try {
      conn.port.postMessage(msg);
      return true;
    } catch {
      disconnectGeneration(conn);
      return false;
    }
  }

  function sendPing(conn: Connection, periodic: boolean) {
    const seq = nextSeq++;
    conn.awaitingSeq = seq;
    if (periodic) {
      conn.periodicSeq = seq;
      conn.periodicSentAt = Date.now();
    }
    send(conn, { type: "PING", seq });
  }

  function pingNow() {
    if (current && pending.size > 0) sendPing(current, false);
  }

  function onPeriodicTick() {
    timer = null;
    const conn = current;
    if (!conn || pending.size === 0) return;
    // 주기 PING 의 미응답만 센다. 즉시 PING 은 셈에 넣지도, 셈을 지우지도 않는다.
    if (
      conn.periodicSeq !== null &&
      Date.now() - conn.periodicSentAt >= KEEP_ALIVE_MS
    ) {
      conn.missed += 1;
    }
    if (conn.missed >= MISSED_PONG_LIMIT) {
      disconnectGeneration(conn);
      return;
    }
    sendPing(conn, true);
    if (conn === current && pending.size > 0) startTimer();
  }

  function handlePong(
    conn: Connection,
    msg: Extract<WingHostMessage, { type: "PONG" }>,
  ) {
    if (msg.seq !== conn.awaitingSeq && msg.seq !== conn.periodicSeq) return;
    // 포트는 순서를 지키므로 이 PONG 이 오면 그 앞의 주기 PING 도 응답된 셈이다.
    if (msg.seq === conn.awaitingSeq) conn.awaitingSeq = null;
    conn.periodicSeq = null;
    conn.missed = 0;
    if (conn.workerEpoch === null) {
      conn.workerEpoch = msg.workerEpoch;
    } else if (conn.workerEpoch !== msg.workerEpoch) {
      disconnectGeneration(conn);
      return;
    }
    const alive = new Set(msg.pending);
    for (const [id, entry] of pending) {
      if (
        entry.generation === conn.generation &&
        entry.sentBeforeSeq !== null &&
        entry.sentBeforeSeq <= msg.seq &&
        !alive.has(id)
      ) {
        settle(id, disconnected());
      }
    }
  }

  function handleMessage(conn: Connection, msg: WingHostMessage) {
    if (conn !== current) return;
    switch (msg.type) {
      case "ATTEMPT":
        pending.get(msg.clientReqId)?.onAttempt?.(msg.attempt);
        return;
      case "RESULT":
        settle(msg.clientReqId, msg.result);
        return;
      case "STATUS":
        notifyStatus(
          msg.waitReason
            ? { pausedUntil: msg.pausedUntil, remaining: msg.remaining, waitReason: msg.waitReason }
            : { pausedUntil: msg.pausedUntil, remaining: msg.remaining },
        );
        return;
      case "PONG":
        handlePong(conn, msg);
        return;
    }
  }

  function addWindowListenersOnce() {
    if (windowListenersAdded) return;
    windowListenersAdded = true;
    deps.addWindowListener("pagehide", () => {
      if (current) disconnectGeneration(current);
    });
    deps.addWindowListener("pageshow", pingNow);
    deps.addWindowListener("visibilitychange", () => {
      if (deps.isVisible()) pingNow();
    });
  }

  /** 연결 순서: connect → 리스너 등록 → generation += 1 */
  function ensureConnection(): Connection {
    if (current) return current;
    const port = deps.connect();
    const conn: Connection = {
      port,
      generation: 0,
      open: true,
      workerEpoch: null,
      awaitingSeq: null,
      periodicSeq: null,
      periodicSentAt: 0,
      missed: 0,
    };
    port.onMessage.addListener((msg) => handleMessage(conn, msg));
    port.onDisconnect.addListener(() => {
      conn.open = false;
      disconnectGeneration(conn);
    });
    generation += 1;
    conn.generation = generation;
    current = conn;
    addWindowListenersOnce();
    return conn;
  }

  function cancel(ids: string[]) {
    const conn = current;
    const targets = ids.filter((id) => pending.has(id));
    if (targets.length === 0) return;
    targets.forEach((id) => settle(id, cancelled()));
    if (conn) send(conn, { type: "CANCEL", clientReqIds: targets });
  }

  function request(
    keyword: string,
    opts: WingRequestOptions = {},
  ): Promise<QueueResult> {
    const { onAttempt, signal } = opts;
    if (signal?.aborted) return Promise.resolve(cancelled());

    let conn: Connection;
    try {
      conn = ensureConnection();
    } catch {
      return Promise.resolve(disconnected());
    }

    const id = String(nextReqId++);
    return new Promise<QueueResult>((resolve) => {
      const wasIdle = pending.size === 0;
      const entry: PendingEntry = {
        resolve,
        onAttempt,
        generation: conn.generation,
        sentBeforeSeq: null,
        detachAbort: () => {},
      };
      pending.set(id, entry);
      if (signal) {
        const onAbort = () => cancel([id]);
        signal.addEventListener("abort", onAbort, { once: true });
        entry.detachAbort = () => signal.removeEventListener("abort", onAbort);
      }

      if (!send(conn, { type: "ENQUEUE", clientReqId: id, keyword })) return;
      if (!pending.has(id)) return;
      entry.sentBeforeSeq = nextSeq;
      if (wasIdle) {
        sendPing(conn, false);
        if (conn === current && pending.size > 0) startTimer();
      }
    });
  }

  return {
    request,
    cancelAll: () => cancel([...pending.keys()]),
    subscribeStatus(fn) {
      statusListeners.add(fn);
      return () => {
        statusListeners.delete(fn);
      };
    },
  };
}

/** 기본 인스턴스. 전역 browser·window·document 는 첫 request 때 읽는다. */
export const wingQueueClient: WingQueueClient = createWingQueueClient({
  connect: () =>
    browser.runtime.connect({
      name: WING_QUEUE_PORT_NAME,
    }) as unknown as WingQueuePortLike,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  addWindowListener: (type, listener) => {
    if (type === "visibilitychange") {
      document.addEventListener(type, listener);
    } else {
      window.addEventListener(type, listener);
    }
  },
  isVisible: () => document.visibilityState === "visible",
});
