import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Complete, Loading } from "./metrics";
import type { ProductState } from "@/types";

const WARNING_TEXT = "정확한 매출가를 알 수 없음";

function completeProduct(
  overrides: Partial<NonNullable<ProductState["data"]>>,
): ProductState {
  return {
    dataId: "d1",
    productName: "테스트 상품",
    productId: "111",
    itemId: "1",
    status: "COMPLETE",
    type: "NORMAL",
    data: {
      brandName: "브랜드",
      pv: 100,
      sales: 10,
      totalSales: 5_000_000,
      rate: "10%",
      ...overrides,
    },
  };
}

describe("완료 상태 매출 렌더", () => {
  it("옵션가 상이 정보가 있어도 경고 없이 매출 금액을 표시한다", () => {
    const product = completeProduct({
      totalSales: 5_000_000,
      priceValidation: {
        hasPriceDifference: true,
        options: [],
        lowestPrice: 0,
        lowestItemId: 0,
        apiPrice: 0,
      },
    });

    const html = renderToStaticMarkup(<Complete p={product} />);

    expect(html).toContain("500만");
    expect(html).not.toContain(WARNING_TEXT);
  });

  it("매출 값이 없으면 '-' 를 표시한다", () => {
    const product = completeProduct({ totalSales: undefined });

    const html = renderToStaticMarkup(<Complete p={product} />);

    expect(html).toContain(">-</span>");
    expect(html).not.toContain(WARNING_TEXT);
  });
});

describe("로딩 상태 표시", () => {
  it("재시도 회차가 없으면 기본 '로딩중' 을 표시한다", () => {
    const html = renderToStaticMarkup(<Loading />);

    expect(html).toContain("로딩중");
  });

  it("재시도 회차가 있으면 '재시도 중 (n/10)' 을 표시한다", () => {
    const html = renderToStaticMarkup(<Loading retryAttempt={2} />);

    expect(html).toContain("재시도 중 (2/10)");
  });
});
