import type { PreMatchingSearchResponse } from "@/types";
import {
  BACKOFF_MS,
  CACHE_TTL_MS,
  EXECUTE_TIMEOUT_MS,
  RATE_LIMIT_MAX_RETRIES,
  SEND_INTERVAL_MS,
} from "./wing-queue-config";
import {
  timeoutFailure,
  WING_MESSAGES,
  wingFailure,
  type QueueResult,
  type WingFailure,
  type WingOutcome,
  type WingQueueStatus,
} from "./wing-queue-types";

/** 쿠팡윙 요청 한 번. 큐가 넘긴 signal 이 abort 되면 네트워크 작업을 끊어야 한다. */
export type WingExecutor = (key: string, signal: AbortSignal) => Promise<WingOutcome>;

export type WingQueueListener = {
  onAttempt?(n: number): void;
  onSettle(result: QueueResult): void;
};

export type WingQueueDeps = {
  execute: WingExecutor;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export interface WingQueue {
  enqueue(
    owner: string,
    clientReqId: string,
    keyword: string | null | undefined,
    listener: WingQueueListener,
  ): void;
  cancel(owner: string, clientReqIds: string[]): void;
  removeOwner(owner: string): void;
  getStatus(owner: string): WingQueueStatus;
  getPendingReqIds(owner: string): string[];
  subscribeStatus(fn: (owner: string) => void): () => void;
  subscribeWorkState(fn: (hasWork: boolean) => void): () => void;
}

type Waiter = {
  owner: string;
  clientReqId: string;
  listener: WingQueueListener;
  settled: boolean;
};

type Entry = {
  entryId: number;
  key: string;
  phase: "QUEUED" | "IN_FLIGHT";
  attempt: number;
  htmlResent: boolean;
  waiters: Map<string, Waiter>;
};

/** 상태 전이 뒤에 부를 외부 알림 묶음 */
type Effects = { calls: Array<() => void>; owners: Set<string> };

const waiterKeyOf = (owner: string, clientReqId: string) => `${owner}|${clientReqId}`;

function safely(fn: () => void) {
  try {
    fn();
  } catch {
    // 받는 쪽 오류가 다른 대기자 정산과 큐 진행을 막지 않게 삼킨다.
  }
}

function executorFailure(err: unknown): WingFailure {
  return wingFailure(
    "PRE_MATCHING_SEARCH_FAILED",
    "상품 검색 요청 실패: \n\n 잠시 후 다시 시도해주세요",
    err instanceof Error ? err.message : String(err),
  );
}

/**
 * 쿠팡윙 pre-matching/search 요청 큐. 동시에 하나만, 앞 요청이 끝나고 1초 뒤(막힘 대기 중이면 대기 뒤)에 보낸다.
 * 브라우저 API 를 쓰지 않는다 — 시간·실행기는 주입한다.
 */
export function createWingQueue({ execute, now, setTimer, clearTimer }: WingQueueDeps): WingQueue {
  const queued: Entry[] = [];
  let inFlight: Entry | null = null;
  let scheduler: "IDLE" | "SCHEDULED" | "EXECUTING" = "IDLE";
  let timer: unknown = null;
  let activeRunId = 0;
  let runSeq = 0;
  let entrySeq = 0;

  let pausedUntil = 0;
  let pauseEndPending = false;
  let consecutiveBlocks = 0;
  let lastFinishedAt = -Infinity;
  const cache = new Map<string, { data: PreMatchingSearchResponse; expiresAt: number }>();

  const statusSubs = new Set<(owner: string) => void>();
  const workSubs = new Set<(hasWork: boolean) => void>();
  let lastHasWork = false;

  const allEntries = (): Entry[] => (inFlight ? [inFlight, ...queued] : [...queued]);
  const hasWork = () => inFlight !== null || queued.length > 0;

  const newEffects = (): Effects => ({ calls: [], owners: new Set() });

  /** 상태를 모두 바꾼 뒤에 부른다. 대상 목록은 미리 복사하고 각 호출은 try/catch 로 감싼다. */
  function flush(fx: Effects) {
    const statusTargets = [...statusSubs];
    for (const call of fx.calls) safely(call);
    for (const owner of fx.owners) {
      for (const fn of statusTargets) safely(() => fn(owner));
    }
    // 알림 안에서 큐가 다시 바뀌었을 수 있으므로 마지막에 현재 값으로 판단한다.
    const work = hasWork();
    if (work !== lastHasWork) {
      lastHasWork = work;
      for (const fn of [...workSubs]) safely(() => fn(work));
    }
  }

  function addLiveOwners(fx: Effects) {
    for (const entry of allEntries()) {
      for (const waiter of entry.waiters.values()) fx.owners.add(waiter.owner);
    }
  }

  /** 2단계 정산: 모두 settled 로 표시하고 떼어 낸 뒤, onSettle 은 flush 에서 부른다. */
  function settleAll(entry: Entry, result: QueueResult, fx: Effects) {
    const targets = [...entry.waiters.values()];
    for (const waiter of targets) {
      waiter.settled = true;
      entry.waiters.delete(waiterKeyOf(waiter.owner, waiter.clientReqId));
      fx.owners.add(waiter.owner);
    }
    for (const waiter of targets) fx.calls.push(() => waiter.listener.onSettle(result));
  }

  /** 대기자 하나를 떼어 낸다. 대기자가 0 이 된 QUEUED 항목은 버린다. */
  function detach(entry: Entry, waiter: Waiter) {
    waiter.settled = true;
    entry.waiters.delete(waiterKeyOf(waiter.owner, waiter.clientReqId));
    if (entry.phase === "QUEUED" && entry.waiters.size === 0) {
      queued.splice(queued.indexOf(entry), 1);
    }
  }

  function stopIfEmpty() {
    if (scheduler !== "SCHEDULED" || queued.length > 0) return;
    clearTimer(timer);
    timer = null;
    scheduler = "IDLE";
  }

  function pump() {
    if (scheduler !== "IDLE" || queued.length === 0) return;
    const startAt = Math.max(lastFinishedAt + SEND_INTERVAL_MS, pausedUntil);
    scheduler = "SCHEDULED";
    timer = setTimer(startNext, Math.max(0, startAt - now()));
  }

  function startNext() {
    timer = null;
    const entry = queued.shift();
    if (!entry) {
      scheduler = "IDLE";
      return;
    }
    scheduler = "EXECUTING";
    entry.phase = "IN_FLIGHT";
    inFlight = entry;

    const runId = ++runSeq;
    activeRunId = runId;
    const controller = new AbortController();
    const watchdog = setTimer(() => {
      controller.abort();
      finish(runId, watchdog, { kind: "error", failure: timeoutFailure() });
    }, EXECUTE_TIMEOUT_MS);

    const fx = newEffects();
    if (pauseEndPending) {
      pauseEndPending = false;
      addLiveOwners(fx);
    }

    let pending: Promise<WingOutcome>;
    try {
      pending = Promise.resolve(execute(entry.key, controller.signal));
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then(
      (outcome) => finish(runId, watchdog, outcome),
      (err: unknown) => finish(runId, watchdog, { kind: "error", failure: executorFailure(err) }),
    );

    flush(fx);
  }

  function finish(runId: number, watchdog: unknown, outcome: WingOutcome) {
    // 실행 감시가 먼저 끝낸 실행의 늦은 결과는 버린다.
    if (runId !== activeRunId) return;
    activeRunId = 0;
    clearTimer(watchdog);
    const entry = inFlight as Entry;
    inFlight = null;
    scheduler = "IDLE";

    const fx = newEffects();
    try {
      handleOutcome(entry, outcome, fx);
    } finally {
      lastFinishedAt = now();
      pump();
    }
    flush(fx);
  }

  function applyPause(fx: Effects) {
    const step = Math.min(consecutiveBlocks, BACKOFF_MS.length - 1);
    pausedUntil = now() + BACKOFF_MS[step];
    consecutiveBlocks += 1;
    pauseEndPending = true;
    addLiveOwners(fx);
  }

  function store(key: string, data: PreMatchingSearchResponse) {
    const t = now();
    for (const [k, v] of cache) if (v.expiresAt < t) cache.delete(k);
    cache.set(key, { data, expiresAt: t + CACHE_TTL_MS });
    consecutiveBlocks = 0;
  }

  function requeueFront(entry: Entry) {
    entry.phase = "QUEUED";
    queued.unshift(entry);
  }

  function handleBlocked(entry: Entry, fx: Effects) {
    entry.attempt += 1;
    const attempt = entry.attempt;
    if (attempt > RATE_LIMIT_MAX_RETRIES) {
      settleAll(entry, wingFailure("RATE_LIMITED", WING_MESSAGES.RATE_LIMITED), fx);
    } else {
      requeueFront(entry);
      for (const waiter of entry.waiters.values()) {
        fx.calls.push(() => {
          if (!waiter.settled) waiter.listener.onAttempt?.(attempt);
        });
      }
    }
    applyPause(fx);
  }

  function handleOutcome(entry: Entry, outcome: WingOutcome, fx: Effects) {
    if (entry.waiters.size === 0) {
      // 받을 대기자가 없어도 성공은 보관하고, 막힘 관측은 다른 요청에도 유효하므로 대기를 건다.
      if (outcome.kind === "ok") store(entry.key, outcome.data);
      else if (outcome.kind === "blocked") applyPause(fx);
      return;
    }
    switch (outcome.kind) {
      case "ok":
        store(entry.key, outcome.data);
        settleAll(entry, { ok: true, data: outcome.data }, fx);
        return;
      case "error":
        settleAll(entry, outcome.failure, fx);
        return;
      case "html":
        if (!entry.htmlResent) {
          entry.htmlResent = true;
          requeueFront(entry);
          return;
        }
        handleBlocked(entry, fx);
        return;
      case "blocked":
        handleBlocked(entry, fx);
        return;
    }
  }

  function findEntry(key: string): Entry | undefined {
    return allEntries().find((entry) => entry.key === key);
  }

  function liveWaitersOf(owner: string): Waiter[] {
    const result: Waiter[] = [];
    for (const entry of allEntries()) {
      for (const waiter of entry.waiters.values()) {
        if (waiter.owner === owner) result.push(waiter);
      }
    }
    return result;
  }

  return {
    enqueue(owner, clientReqId, keyword, listener) {
      const fx = newEffects();
      const key = keyword == null ? "" : String(keyword).trim();
      if (!key) {
        fx.calls.push(() =>
          listener.onSettle(wingFailure("NO_PRODUCT_ID", WING_MESSAGES.NO_PRODUCT_ID)),
        );
        flush(fx);
        return;
      }

      const cached = cache.get(key);
      if (cached && now() <= cached.expiresAt) {
        fx.calls.push(() => listener.onSettle({ ok: true, data: cached.data }));
        flush(fx);
        return;
      }

      let entry = findEntry(key);
      if (!entry) {
        entry = {
          entryId: ++entrySeq,
          key,
          phase: "QUEUED",
          attempt: 0,
          htmlResent: false,
          waiters: new Map(),
        };
        queued.push(entry);
      }
      const waiter: Waiter = { owner, clientReqId, listener, settled: false };
      entry.waiters.set(waiterKeyOf(owner, clientReqId), waiter);
      if (entry.attempt > 0) {
        const attempt = entry.attempt;
        fx.calls.push(() => {
          if (!waiter.settled) listener.onAttempt?.(attempt);
        });
      }
      fx.owners.add(owner);
      pump();
      flush(fx);
    },

    cancel(owner, clientReqIds) {
      const fx = newEffects();
      for (const clientReqId of clientReqIds) {
        const wKey = waiterKeyOf(owner, clientReqId);
        const entry = allEntries().find((e) => e.waiters.has(wKey));
        if (!entry) continue;
        const waiter = entry.waiters.get(wKey) as Waiter;
        detach(entry, waiter);
        fx.owners.add(owner);
        fx.calls.push(() =>
          waiter.listener.onSettle(wingFailure("CANCELLED", WING_MESSAGES.CANCELLED)),
        );
      }
      stopIfEmpty();
      flush(fx);
    },

    removeOwner(owner) {
      const fx = newEffects();
      for (const entry of allEntries()) {
        for (const waiter of [...entry.waiters.values()]) {
          if (waiter.owner !== owner) continue;
          detach(entry, waiter);
          fx.owners.add(owner);
        }
      }
      stopIfEmpty();
      flush(fx);
    },

    getStatus(owner) {
      const remaining = liveWaitersOf(owner).length;
      const paused = now() < pausedUntil && remaining > 0;
      return { pausedUntil: paused ? pausedUntil : null, remaining };
    },

    getPendingReqIds(owner) {
      return liveWaitersOf(owner).map((waiter) => waiter.clientReqId);
    },

    subscribeStatus(fn) {
      statusSubs.add(fn);
      return () => {
        statusSubs.delete(fn);
      };
    },

    subscribeWorkState(fn) {
      workSubs.add(fn);
      return () => {
        workSubs.delete(fn);
      };
    },
  };
}
