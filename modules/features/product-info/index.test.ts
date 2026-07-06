import { describe, it, expect, afterEach } from "vitest";
import {
  shouldInvalidateOnMutation,
  injectLicenseRequiredBanner,
} from "./index";

afterEach(() => {
  document.body.innerHTML = "";
});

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

describe("라이선스 활성화 필요 배너 주입", () => {
  it("미인증 상태에서 배너를 상세 컨테이너에 실제로 붙인다", async () => {
    document.body.innerHTML =
      '<div class="prod-atf-contents"><header>h</header></div>';

    await injectLicenseRequiredBanner();

    const root = document.querySelector(".prod-atf-contents");
    expect(root?.querySelector(".ct-prodinfo")).not.toBeNull();
  });
});
