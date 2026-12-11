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

/** 라벨 글자로 지표 칸을 찾아 그 값 글자를 돌려준다. */
function metricValue(html: string, label: string): string | undefined {
  const root = document.createElement("div");
  root.innerHTML = html;
  const metric = Array.from(root.querySelectorAll(".metric")).find((el) =>
    el.querySelector(".label")?.textContent?.trim().startsWith(label),
  );
  return metric?.querySelector(".value")?.textContent ?? undefined;
}

describe("완료 상태 값이 없는 지표", () => {
  it("조회수가 없으면 조회수 칸에 「-」 를 표시한다", () => {
    const product = completeProduct({ pv: undefined });

    const html = renderToStaticMarkup(<Complete p={product} />);

    expect(metricValue(html, "조회수")).toBe("-");
  });

  it("판매량이 없으면 판매량 칸에 「개」 없이 「-」 를 표시한다", () => {
    const product = completeProduct({ sales: undefined });

    const html = renderToStaticMarkup(<Complete p={product} />);

    expect(metricValue(html, "판매량")).toBe("-");
  });

  it("값이 있으면 조회수 · 판매량을 그대로 표시한다", () => {
    const product = completeProduct({ pv: 1234, sales: 56 });

    const html = renderToStaticMarkup(<Complete p={product} />);

    expect([metricValue(html, "조회수"), metricValue(html, "판매량")]).toEqual(["1,234", "56개"]);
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
