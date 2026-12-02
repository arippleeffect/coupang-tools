import { describe, it, expect } from "vitest";
import { createListRunController } from "./list-run";

describe("지표보기 실행 단위", () => {
  it("새 실행을 시작하면 이전 실행의 요청은 취소되고 더 이상 현재 실행이 아니다", () => {
    const runs = createListRunController();
    const first = runs.start();

    const second = runs.start();

    expect(first.signal.aborted).toBe(true);
    expect(runs.isCurrent(first.generation)).toBe(false);
    expect(runs.current()).toEqual(second);
    expect(second.signal.aborted).toBe(false);
  });

  it("실행을 멈추면 현재 실행의 요청이 취소되고 현재 실행이 없어진다", () => {
    const runs = createListRunController();
    const run = runs.start();

    runs.abort();

    expect(run.signal.aborted).toBe(true);
    expect(runs.current()).toBeNull();
    expect(runs.isCurrent(run.generation)).toBe(false);
  });

  it("미룬 시작은 이전 실행을 즉시 현재에서 빼되 요청 취소는 abortPrevious 를 부를 때까지 미룬다", () => {
    const runs = createListRunController();
    const first = runs.start();

    const second = runs.startDeferred();

    expect(runs.isCurrent(first.generation)).toBe(false);
    expect(first.signal.aborted).toBe(false);
    second.abortPrevious();
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(runs.isCurrent(second.generation)).toBe(true);
  });
});
