import { describe, it, expect } from "vitest";
import { toCardFailure } from "./failure";
import { WING_MESSAGES } from "@/modules/core/wing-queue-types";

describe("카드 실패 분류", () => {
  it("쿠팡윙 로그인이 없으면 로그인 안내로 분류한다", () => {
    const result = toCardFailure({
      code: "NO_XSRF_TOKEN",
      message: "새 탭에서 쿠팡윙 로그인을 해주세요",
    });

    expect(result).toBe("LOGIN");
  });

  it("매칭 상품이 없으면 빈 카드로 분류한다", () => {
    const result = toCardFailure({ code: "EMPTY", message: "No product" });

    expect(result).toBe("EMPTY");
  });

  it.each(["CANCELLED", "QUEUE_DISCONNECTED"])(
    "%s 는 토스트 없는 실패로 분류한다",
    (code) => {
      const result = toCardFailure({ code, message: "요청을 중지했습니다." });

      expect(result).toBe("FAIL_SILENT");
    },
  );

  it("카탈로그 매칭 제한은 로그인 안내가 아니라 토스트를 띄우는 실패로 분류한다", () => {
    const result = toCardFailure({
      code: "SEARCH_RESTRICTED",
      message: WING_MESSAGES.SEARCH_RESTRICTED,
    });

    expect(result).toBe("FAIL_TOAST");
  });

  it("요청 과다로 끝나면 토스트를 띄우는 실패로 분류한다", () => {
    const result = toCardFailure({
      code: "RATE_LIMITED",
      message: "요청이 많아 잠시 후 다시 시도해주세요.",
    });

    expect(result).toBe("FAIL_TOAST");
  });

  it("예상 밖 오류는 토스트를 띄우는 실패로 분류한다", () => {
    const result = toCardFailure(new Error("boom"));

    expect(result).toBe("FAIL_TOAST");
  });
});
