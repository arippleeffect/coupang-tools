import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactNode } from "react";
import { mountQueueStatus, type QueueStatusUi } from "./index";
import type { WingQueueStatus } from "@/modules/core/wing-queue-types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = () => new Promise((r) => setTimeout(r, 0));

type Deferred = { resolve: () => void; reject: () => void };

/** auto: createUi 가 바로 끝난다. 아니면 pending[i].resolve()/reject() 로 직접 끝낸다. */
function setup(opts: { auto?: boolean } = { auto: true }) {
  let now = 1_000_000;
  let listener: (s: WingQueueStatus) => void = () => {};
  const unsubscribe = vi.fn();
  const client = {
    subscribeStatus: (fn: (s: WingQueueStatus) => void) => {
      listener = fn;
      return unsubscribe;
    },
    // 실제 wingQueueClient.cancelAll 처럼 STATUS 를 직접 내보내지 않는다(내려가는 건 background STATUS 가 온 뒤).
    cancelAll: vi.fn(),
  };

  let tick: (() => void) | null = null;
  const fakeSetInterval = vi.fn((fn: () => void) => {
    tick = fn;
    return 7 as unknown as ReturnType<typeof setInterval>;
  });
  const fakeClearInterval = vi.fn(() => {
    tick = null;
  });

  // 가짜 UI: 실제 DOM 컨테이너에 createRoot 로 그린다.
  const boxes: HTMLElement[] = [];
  const pending: Deferred[] = [];
  const createUi = vi.fn((): Promise<QueueStatusUi> => {
    const container = document.createElement("div");
    let root: Root | null = null;
    const ui: QueueStatusUi = {
      render: (el: ReactNode) => {
        act(() => root!.render(el));
      },
      remove: () => {
        act(() => root?.unmount());
        container.remove();
        boxes.splice(boxes.indexOf(container), 1);
      },
    };
    const mount = () => {
      document.body.appendChild(container);
      root = createRoot(container);
      boxes.push(container);
      return ui;
    };
    if (opts.auto) return Promise.resolve(mount());
    return new Promise((resolve, reject) => {
      pending.push({ resolve: () => resolve(mount()), reject: () => reject(new Error("fail")) });
    });
  });

  const stop = mountQueueStatus({
    ctx: {} as never,
    client,
    createUi,
    setInterval: fakeSetInterval as never,
    clearInterval: fakeClearInterval as never,
    now: () => now,
  });

  return {
    stop,
    boxes,
    pending,
    unsubscribe,
    client,
    fakeSetInterval,
    createUi,
    send: (s: WingQueueStatus) => listener(s),
    runTick: () => tick?.(),
    hasTimer: () => tick !== null,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
    text: () => boxes[0]?.querySelector('[role="status"]')?.textContent ?? "",
    stopButton: () =>
      Array.from(boxes[0]?.querySelectorAll("button") ?? []).find((b) => b.textContent === "중지")!,
  };
}

let current: ReturnType<typeof setup> | null = null;
function start(opts?: { auto?: boolean }) {
  current = setup(opts);
  return current;
}

afterEach(() => {
  current?.stop();
  current = null;
  document.body.innerHTML = "";
});

describe("mountQueueStatus", () => {
  it("보임 STATUS 는 상자를 한 번 띄우고, 숨김 STATUS 는 내리고 1초 타이머를 정리한다", async () => {
    const h = start();
    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    await flush();

    expect(h.boxes).toHaveLength(1);
    expect(h.createUi).toHaveBeenCalledTimes(1);
    expect(h.text()).toContain("남은 대기 10초");
    expect(h.hasTimer()).toBe(true);

    h.send({ pausedUntil: null, remaining: 0 });

    expect(h.boxes).toHaveLength(0);
    expect(h.hasTimer()).toBe(false);
  });

  it("떠 있는 동안 새 STATUS 가 오면 새 값으로 다시 그린다(새로 띄우지 않고 타이머도 하나)", async () => {
    const h = start();
    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    await flush();

    h.send({ pausedUntil: h.now() + 20_000, remaining: 2 });

    expect(h.text()).toContain("남은 대기 20초");
    expect(h.text()).toContain("남은 요청 2건");
    expect(h.createUi).toHaveBeenCalledTimes(1);
    expect(h.boxes).toHaveLength(1);
    expect(h.fakeSetInterval).toHaveBeenCalledTimes(1);
  });

  it("createUi 가 끝나기 전에 숨김 STATUS 가 오면 생성이 끝난 뒤 상자가 남지 않는다", async () => {
    const h = start({ auto: false });
    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    h.send({ pausedUntil: null, remaining: 0 });

    h.pending[0].resolve();
    await flush();

    expect(h.boxes).toHaveLength(0);
    expect(h.hasTimer()).toBe(false);
  });

  it("pausedUntil 이 지나면 STATUS 없이도 1초 틱에서 내린다", async () => {
    const h = start();
    h.send({ pausedUntil: h.now() + 2_000, remaining: 3 });
    await flush();

    h.advance(1_000);
    h.runTick();
    expect(h.boxes).toHaveLength(1);
    expect(h.text()).toContain("남은 대기 1초");

    h.advance(1_000);
    h.runTick();
    expect(h.boxes).toHaveLength(0);
    expect(h.hasTimer()).toBe(false);
  });

  it("createUi 가 거부된 뒤 다음 보임 STATUS 에서 createUi 를 다시 불러 상자가 뜬다", async () => {
    const h = start({ auto: false });
    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    h.pending[0].reject();
    await flush();
    expect(h.boxes).toHaveLength(0);

    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    expect(h.createUi).toHaveBeenCalledTimes(2);
    h.pending[1].resolve();
    await flush();

    expect(h.boxes).toHaveLength(1);
    expect(h.text()).toContain("남은 대기 10초");
  });

  it("생성 중에 보임 STATUS 를 두 번 보내도 createUi 는 1번, 상자는 1개다", async () => {
    const h = start({ auto: false });
    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    h.send({ pausedUntil: h.now() + 12_000, remaining: 2 });

    expect(h.createUi).toHaveBeenCalledTimes(1);
    h.pending[0].resolve();
    await flush();

    expect(h.boxes).toHaveLength(1);
    expect(h.text()).toContain("남은 대기 12초");
  });

  it("createUi 가 끝나기 전에 정리 함수를 부르면 생성이 끝난 뒤 상자가 남지 않고 타이머도 없다", async () => {
    const h = start({ auto: false });
    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });

    h.stop();
    h.pending[0].resolve();
    await flush();

    expect(h.boxes).toHaveLength(0);
    expect(h.hasTimer()).toBe(false);
  });

  it("[중지] 를 누르면 client.cancelAll() 이 불리고, background 의 숨김 STATUS 가 오면 상자가 내려간다", async () => {
    const h = start();
    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    await flush();

    act(() => h.stopButton().click());

    expect(h.client.cancelAll).toHaveBeenCalledTimes(1);
    expect(h.boxes).toHaveLength(1);

    h.send({ pausedUntil: null, remaining: 0 });

    expect(h.boxes).toHaveLength(0);
  });

  it("[중지] 로 상자가 내려가도 상자를 띄우기 전에 포커스가 있던 요소로 포커스가 돌아간다", async () => {
    const h = start();
    const origin = document.createElement("button");
    document.body.appendChild(origin);
    origin.focus();

    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    await flush();
    h.stopButton().focus();
    act(() => h.stopButton().click());

    expect(document.activeElement).toBe(origin);
  });

  it("포커스를 돌려줄 요소가 DOM 에서 빠졌으면 아무것도 하지 않는다", async () => {
    const h = start();
    const origin = document.createElement("button");
    document.body.appendChild(origin);
    origin.focus();

    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    await flush();
    origin.remove();
    h.stopButton().focus();

    expect(() => act(() => h.stopButton().click())).not.toThrow();
    expect(document.activeElement).not.toBe(origin);
  });

  it("반환된 정리 함수는 구독을 해제하고 타이머를 정리하며 상자를 내린다", async () => {
    const h = start();
    h.send({ pausedUntil: h.now() + 10_000, remaining: 3 });
    await flush();

    h.stop();

    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
    expect(h.hasTimer()).toBe(false);
    expect(h.boxes).toHaveLength(0);
  });
});
