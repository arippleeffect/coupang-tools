import { describe, it, expect, vi, afterEach } from "vitest";
import { retryOnRateLimit } from "./rate-limit-retry";

const rateLimitedError = { code: "RATE_LIMITED", message: "요청 과다" };

afterEach(() => {
  vi.useRealTimers();
});

describe("retryOnRateLimit", () => {
  it("첫 시도에 성공하면 결과를 그대로 반환하고 재시도하지 않는다", async () => {
    const onAttempt = vi.fn();
    const fn = vi.fn().mockResolvedValue("ok");

    const result = await retryOnRateLimit(fn, { onAttempt });

    expect(result).toBe("ok");
    expect(onAttempt).not.toHaveBeenCalled();
  });

  it("RATE_LIMITED 로 2회 실패 후 성공하면 delayMs 대기 뒤 결과를 반환하고 onAttempt 를 순번대로 호출한다", async () => {
    vi.useFakeTimers();
    const attempts: number[] = [];
    const fn = vi
      .fn()
      .mockRejectedValueOnce(rateLimitedError)
      .mockRejectedValueOnce(rateLimitedError)
      .mockResolvedValue("done");

    const promise = retryOnRateLimit(fn, {
      delayMs: 10_000,
      onAttempt: (n) => attempts.push(n),
    });
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await promise;

    expect(result).toBe("done");
    expect(attempts).toEqual([1, 2]);
  });

  it("RATE_LIMITED 가 아닌 에러는 즉시 rethrow 하고 재시도하지 않는다", async () => {
    const onAttempt = vi.fn();
    const emptyError = { code: "EMPTY", message: "없음" };
    const fn = vi.fn().mockRejectedValue(emptyError);

    await expect(retryOnRateLimit(fn, { onAttempt })).rejects.toBe(emptyError);

    expect(onAttempt).not.toHaveBeenCalled();
  });

  it("기본 maxRetries(10) 를 모두 소진해도 RATE_LIMITED 면 마지막 에러를 rethrow 한다", async () => {
    vi.useFakeTimers();
    const onAttempt = vi.fn();
    const fn = vi.fn().mockRejectedValue(rateLimitedError);

    const promise = retryOnRateLimit(fn, { delayMs: 10_000, onAttempt });
    const expectation = expect(promise).rejects.toBe(rateLimitedError);
    await vi.advanceTimersByTimeAsync(100_000);
    await expectation;

    expect(onAttempt).toHaveBeenCalledTimes(10);
  });
});
