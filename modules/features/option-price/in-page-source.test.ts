import { describe, it, expect, afterEach } from "vitest";
import { collectNextFText } from "./in-page-source";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("in-page __next_f 텍스트 수집", () => {
  it("__next_f 를 포함한 정적 script 텍스트를 이어붙여 반환한다", () => {
    // type 을 비실행 MIME 으로 둬 jsdom 의 스크립트 실행 부수효과를 배제한다.
    // collectNextFText 는 type 과 무관하게 script.textContent 만 읽으므로 동작은 동일.
    const script = document.createElement("script");
    script.type = "application/json";
    script.textContent =
      'self.__next_f.push([1,"...\\"attributeVendorItemMap\\":{}..."])';
    document.body.appendChild(script);

    const text = collectNextFText();

    expect(text).toContain("__next_f");
    expect(text).toContain("attributeVendorItemMap");
  });

  it("__next_f script 가 없으면 빈 문자열을 반환한다", () => {
    const text = collectNextFText();

    expect(text).toBe("");
  });
});
