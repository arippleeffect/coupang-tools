import { describe, it, expect } from "vitest";
import { resolveInitialProductId } from "./index";

describe("초기화 구간 상품 id 재확인", () => {
  it("초기화 gap 동안 상품이 그대로면 현재 상품 id 로 진행한다", () => {
    const result = resolveInitialProductId("A", "A");

    expect(result).toBe("A");
  });

  it("초기화 gap 동안 상품이 바뀌면 캡처한 id 가 아니라 최신 현재 id 로 진행한다", () => {
    const result = resolveInitialProductId("A", "B");

    expect(result).toBe("B");
  });

  it("상품 페이지를 벗어나 현재 id 가 없으면 진행을 중단한다", () => {
    const result = resolveInitialProductId("A", null);

    expect(result).toBeNull();
  });
});
