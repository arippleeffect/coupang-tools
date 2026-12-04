import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createKeepAlive } from "./keep-alive";

beforeEach(() => {
  // 거부 검사에 실제 setTimeout 이 필요하므로 주기 타이머만 가짜로 바꾼다.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});

afterEach(() => {
  vi.useRealTimers();
});

function setup(ping: () => Promise<unknown> = () => Promise.resolve()) {
  let emitWorkState: (hasWork: boolean) => void = () => {};
  let pings = 0;
  createKeepAlive({
    subscribeWorkState: (fn) => {
      emitWorkState = fn;
      return () => {};
    },
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
    ping: () => {
      pings += 1;
      return ping();
    },
  });
  return {
    emit: (hasWork: boolean) => emitWorkState(hasWork),
    pings: () => pings,
  };
}

describe("기준 7 — keep-alive", () => {
  it("일이 생기면 20초마다 ping 한다", () => {
    const keepAlive = setup();
    keepAlive.emit(true);

    vi.advanceTimersByTime(60_000);

    expect(keepAlive.pings()).toBe(3);
  });

  it("일이 없다는 알림만 받으면 타이머를 만들지 않고 ping 도 없다", () => {
    const keepAlive = setup();

    keepAlive.emit(false);
    vi.advanceTimersByTime(60_000);

    expect([vi.getTimerCount(), keepAlive.pings()]).toEqual([0, 0]);
  });

  it("일이 있다는 알림을 두 번 받아도 타이머는 하나다", () => {
    const keepAlive = setup();
    keepAlive.emit(true);

    keepAlive.emit(true);
    vi.advanceTimersByTime(20_000);

    expect([vi.getTimerCount(), keepAlive.pings()]).toEqual([1, 1]);
  });

  it("일이 없어지면 멈춘다", () => {
    const keepAlive = setup();
    keepAlive.emit(true);
    vi.advanceTimersByTime(20_000);

    keepAlive.emit(false);
    vi.advanceTimersByTime(60_000);

    expect([vi.getTimerCount(), keepAlive.pings()]).toEqual([0, 1]);
  });

  it("멈춘 뒤 다시 일이 생기면 다시 켜진다", () => {
    const keepAlive = setup();
    keepAlive.emit(true);
    keepAlive.emit(false);

    keepAlive.emit(true);
    vi.advanceTimersByTime(20_000);

    expect(keepAlive.pings()).toBe(1);
  });

  it("ping 이 거부돼도 처리되지 않은 거부가 남지 않는다", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const keepAlive = setup(() => Promise.reject(new Error("ping 실패")));
    keepAlive.emit(true);

    vi.advanceTimersByTime(20_000);
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off("unhandledRejection", onUnhandled);

    expect([keepAlive.pings(), unhandled]).toEqual([1, []]);
  });
});
