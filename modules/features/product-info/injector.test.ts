import { describe, it, expect, afterEach } from "vitest";
import { injectProductInfoAfterHeader, injectLoadingProductInfo } from "./injector";

// injector 는 실제 document.querySelector(".prod-atf-contents") 를 앵커로 쓴다.
function setupRoot(): void {
  document.body.innerHTML =
    '<div class="prod-atf-contents"><header>h</header></div>';
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("injectProductInfoAfterHeader 매출 숨김/표시 렌더", () => {
  it("revenueHidden=true 이면 경고 마크업을 렌더하고 매출 숫자를 숨긴다", () => {
    setupRoot();

    injectProductInfoAfterHeader({
      productId: "123",
      sales28d: 10,
      revenueHidden: true,
      totalSales: undefined,
    });

    const banner = document.querySelector(".ct-prodinfo");
    expect(banner).not.toBeNull();
    const html = banner!.innerHTML;
    expect(html).toContain("ct-price-warn");
    expect(html).toContain("정확한 매출가를 알 수 없음");
    expect(html).not.toContain("ct-revenue-display");
  });

  it("revenueHidden=false 이면 ct-revenue-display 로 매출 숫자를 렌더한다", () => {
    setupRoot();

    injectProductInfoAfterHeader({
      productId: "123",
      sales28d: 10,
      revenueHidden: false,
      totalSales: "16,000원",
    });

    const banner = document.querySelector(".ct-prodinfo");
    expect(banner).not.toBeNull();
    const html = banner!.innerHTML;
    expect(html).toContain("ct-revenue-display");
    expect(html).toContain("16,000원");
    expect(html).not.toContain("ct-price-warn");
  });

  it("revenueHidden=false 면 priceValidation.hasPriceDifference=true 여도 매출 숫자를 렌더한다", () => {
    setupRoot();

    injectProductInfoAfterHeader({
      productId: "123",
      sales28d: 10,
      revenueHidden: false,
      totalSales: "16,000원",
      priceValidation: {
        hasPriceDifference: true,
        options: [],
        lowestPrice: 0,
        lowestItemId: 0,
        apiPrice: 0,
      },
    });

    const banner = document.querySelector(".ct-prodinfo");
    expect(banner).not.toBeNull();
    const html = banner!.innerHTML;
    expect(html).toContain("ct-revenue-display");
    expect(html).toContain("16,000원");
    expect(html).not.toContain("ct-price-warn");
  });
});

describe("injectProductInfoAfterHeader 매출 숨김 사유별 문구", () => {
  it("사유가 PRICE_DIFF 이면 옵션 판매가 상이 문구를 렌더한다", () => {
    setupRoot();

    injectProductInfoAfterHeader({
      productId: "123",
      sales28d: 10,
      revenueHidden: true,
      revenueHiddenReason: "PRICE_DIFF",
    });

    const tooltip = document.querySelector(".ct-warn-tooltip");
    expect(tooltip?.textContent).toContain("판매가가 상이");
  });

  it("사유가 NO_DATA 이면 가격 상이로 단정하지 않는 중립 문구를 렌더한다", () => {
    setupRoot();

    injectProductInfoAfterHeader({
      productId: "123",
      sales28d: 10,
      revenueHidden: true,
      revenueHiddenReason: "NO_DATA",
    });

    const tooltip = document.querySelector(".ct-warn-tooltip");
    expect(tooltip?.textContent).not.toContain("상이");
  });
});

describe("injectProductInfoAfterHeader XSS 방어", () => {
  it("브랜드에 마크업이 들어와도 실행 가능한 요소로 주입하지 않는다", () => {
    setupRoot();

    injectProductInfoAfterHeader({
      productId: "123",
      brand: '<img src=x onerror="alert(1)">',
      sales28d: 10,
      revenueHidden: false,
      totalSales: "1,000원",
    });

    const banner = document.querySelector(".ct-prodinfo");
    expect(banner!.querySelector("img")).toBeNull();
  });
});

describe("상세 로딩 배너 재시도 회차", () => {
  it("재시도 회차가 있으면 '재시도 중 (n/10)' 을 표시한다", () => {
    setupRoot();

    injectLoadingProductInfo(2);

    expect(document.querySelector(".ct-prodinfo")?.textContent).toContain("재시도 중 (2/10)");
  });
});

describe("injectProductInfoAfterHeader 판매량 표기", () => {
  it("sales28d 가 없으면 '-개' 가 아니라 단위 없는 '-' 를 렌더한다", () => {
    setupRoot();
    injectProductInfoAfterHeader({ productId: "1" });
    const sales = document.querySelector(".ct-prodinfo .chip.sales");
    expect(sales?.textContent).toBe("-");
  });

  it("sales28d 가 있으면 '개' 단위를 붙인다", () => {
    setupRoot();
    injectProductInfoAfterHeader({ productId: "1", sales28d: 1234 });
    const sales = document.querySelector(".ct-prodinfo .chip.sales");
    expect(sales?.textContent).toBe("1,234개");
  });
});
