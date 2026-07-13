import { describe, it, expect } from "vitest";
import { RequestTokenController } from "./request-token";

describe("RequestTokenController", () => {
  it("가장 최근에 시작한 요청 토큰은 최신이다", () => {
    const controller = new RequestTokenController();

    const token = controller.next();

    expect(controller.isLatest(token)).toBe(true);
  });

  it("더 늦게 시작한 요청이 있으면 이전 요청 토큰은 최신이 아니다", () => {
    const controller = new RequestTokenController();
    const stale = controller.next();

    controller.next();

    expect(controller.isLatest(stale)).toBe(false);
  });

  it("이전 요청을 밀어낸 뒤 새로 시작한 요청 토큰은 다시 최신이다", () => {
    const controller = new RequestTokenController();
    controller.next();

    const fresh = controller.next();

    expect(controller.isLatest(fresh)).toBe(true);
  });

  it("무효화하면 이전에 시작한 요청 토큰은 더 이상 최신이 아니다", () => {
    const controller = new RequestTokenController();
    const inflight = controller.next();

    controller.invalidate();

    expect(controller.isLatest(inflight)).toBe(false);
  });

  it("무효화한 뒤 새로 시작한 요청 토큰은 다시 최신이다", () => {
    const controller = new RequestTokenController();
    controller.next();
    controller.invalidate();

    const fresh = controller.next();

    expect(controller.isLatest(fresh)).toBe(true);
  });
});
