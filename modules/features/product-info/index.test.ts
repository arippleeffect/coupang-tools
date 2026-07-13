import { describe, it, expect } from "vitest";
import { shouldInvalidateOnMutation } from "./index";

describe("MutationObserver 동기 상품 변경 감지", () => {
  it("현재 URL 상품 id 가 마지막 렌더한 상품과 다르면 즉시 무효화 대상이다", () => {
    const result = shouldInvalidateOnMutation("B", "A");

    expect(result).toBe(true);
  });

  it("현재 URL 상품 id 가 마지막 렌더한 상품과 같으면 무효화하지 않는다", () => {
    const result = shouldInvalidateOnMutation("A", "A");

    expect(result).toBe(false);
  });

  it("현재 URL 에서 상품 id 를 못 읽으면 무효화하지 않는다", () => {
    const result = shouldInvalidateOnMutation(null, "A");

    expect(result).toBe(false);
  });
});
