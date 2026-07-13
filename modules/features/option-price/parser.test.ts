import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OptionPrice, OptionPriceInfo } from "@/types";
import {
  parseAttributeVendorItemMap,
  comparePrices,
  decideDetailRevenue,
  decideDetailRevenueWithSources,
} from "./parser";

const FIXTURES_DIR = join(
  process.cwd(),
  "modules/features/option-price/__fixtures__",
);

/** 모든 fixture 옵션의 addToCartUrl 에 박힌 현재 상세 productId */
const CURRENT_PID = "9386274081";

function loadFixture(name: string): string {
  return readFileSync(join(FIXTURES_DIR, name), "utf8");
}

describe("RSC 옵션가 추출", () => {
  it("실제 상품 RSC에서 옵션 3개와 옵션별 정가/쿠폰가를 추출한다", () => {
    const text = loadFixture("vp-products-9386274081.txt");

    const options = parseAttributeVendorItemMap(text, CURRENT_PID);

    expect(options).toHaveLength(3);
    expect(options.map((o) => o.salePrice)).toEqual([16000, 13900, 16000]);
    expect(options.map((o) => o.couponPrice)).toEqual([15800, 13700, 15800]);
    expect(options[0]).toEqual({
      itemId: 27870258307,
      vendorItemId: 94829473392,
      salePrice: 16000,
      couponPrice: 15800,
      soldOut: false,
      optionName:
        "1+1 필모어 9세대 두꺼운 3D메모리폼 높은 팔걸이 쿠션, 라이트그레이",
    });
  });

  it("빈 텍스트는 빈 배열을 반환한다", () => {
    const options = parseAttributeVendorItemMap("", CURRENT_PID);

    expect(options).toEqual([]);
  });

  it("RSC 구조가 없는 텍스트는 빈 배열을 반환한다", () => {
    const options = parseAttributeVendorItemMap(
      "<html>no rsc payload here</html>",
      CURRENT_PID,
    );

    expect(options).toEqual([]);
  });
});

describe("productId 스코핑", () => {
  it("옵션 addToCartUrl 의 productId 가 현재 상세 pid 와 다르면 그 옵션을 채택하지 않는다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-mismatch-pid.txt"),
      CURRENT_PID,
    );

    expect(options).toEqual([]);
  });

  it("이전 상품과 현재 상품 script 가 이어붙어도 현재 pid 옵션만 추출한다", () => {
    const concatenated =
      loadFixture("vp-products-mismatch-pid.txt") +
      loadFixture("vp-products-9386274081.txt");

    const options = parseAttributeVendorItemMap(concatenated, CURRENT_PID);

    expect(options).toHaveLength(3);
    expect(options.map((o) => o.itemId)).toEqual([
      27870258307, 27870258317, 27870258309,
    ]);
  });
});

describe("쿠폰가 폴백", () => {
  it("in-stock 옵션에 couponPrice 가 없으면 finalPrice 를 base 로 채택해 옵션을 유지한다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-no-coupon.txt"),
      CURRENT_PID,
    );

    expect(options).toHaveLength(1);
    expect(options[0].salePrice).toBe(12000);
    expect(options[0].couponPrice).toBe(11500);
  });

  it("전 옵션이 품절이고 가격이 없으면 유효 옵션이 하나도 없다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-all-soldout.txt"),
      CURRENT_PID,
    );

    expect(options).toEqual([]);
  });
});

describe("옵션가 비교", () => {
  it("정가가 옵션마다 다르면 매출 계산 불가다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-9386274081.txt"),
      CURRENT_PID,
    );

    const comparison = comparePrices(options);

    expect(comparison.allSalePriceEqual).toBe(false);
    expect(comparison.calculable).toBe(false);
  });

  it("정가와 쿠폰가가 전부 같으면 매출 계산 가능하다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-equal-price.txt"),
      CURRENT_PID,
    );

    const comparison = comparePrices(options);

    expect(comparison.allSalePriceEqual).toBe(true);
    expect(comparison.allCouponPriceEqual).toBe(true);
    expect(comparison.calculable).toBe(true);
  });

  it("정가는 같지만 쿠폰가만 다르면 매출 계산 불가다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-coupon-diff.txt"),
      CURRENT_PID,
    );

    const comparison = comparePrices(options);

    expect(comparison.allSalePriceEqual).toBe(true);
    expect(comparison.allCouponPriceEqual).toBe(false);
    expect(comparison.calculable).toBe(false);
  });

  it("품절 옵션을 제외한 나머지가 동일가면 매출 계산 가능하다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-soldout-mixed.txt"),
      CURRENT_PID,
    );

    const comparison = comparePrices(options);

    expect(comparison.options).toHaveLength(2);
    expect(comparison.allSalePriceEqual).toBe(true);
    expect(comparison.calculable).toBe(true);
  });

  it("옵션이 하나도 없으면 안전하게 계산 불가를 반환한다", () => {
    const comparison = comparePrices([]);

    expect(comparison.calculable).toBe(false);
  });
});

describe("상세 매출 표시 결정", () => {
  it("유효 옵션의 쿠폰가가 서로 다르면 매출을 숨긴다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-coupon-diff.txt"),
      CURRENT_PID,
    );

    const decision = decideDetailRevenue(options, 100, false);

    expect(decision).toEqual({ hidden: true, reason: "PRICE_DIFF" });
  });

  it("유효 옵션의 쿠폰가가 모두 같으면 공통 쿠폰가 × 판매량을 매출로 표시한다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-equal-price.txt"),
      CURRENT_PID,
    );

    const decision = decideDetailRevenue(options, 100, false);

    expect(decision).toEqual({ revenue: 1580000, hidden: false });
  });

  it("쿠폰가가 없는 in-stock 옵션은 폴백가로 매출을 계산해 표시한다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-no-coupon.txt"),
      CURRENT_PID,
    );

    const decision = decideDetailRevenue(options, 200, false);

    expect(decision).toEqual({ revenue: 2300000, hidden: false });
  });

  it("유효 옵션이 하나도 없으면(전 품절) 매출을 숨긴다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-all-soldout.txt"),
      CURRENT_PID,
    );

    const decision = decideDetailRevenue(options, 100, false);

    expect(decision).toEqual({ hidden: true, reason: "NO_DATA" });
  });

  it("쿠폰가가 같아도 API 판정이 상이면 매출을 숨긴다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-equal-price.txt"),
      CURRENT_PID,
    );

    const decision = decideDetailRevenue(options, 100, true);

    expect(decision).toEqual({ hidden: true, reason: "PRICE_DIFF" });
  });

  it("판매량이 NaN이면 매출을 숨긴다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-equal-price.txt"),
      CURRENT_PID,
    );

    const decision = decideDetailRevenue(options, Number.NaN, false);

    expect(decision).toEqual({ hidden: true, reason: "NO_DATA" });
  });

  it("판매량이 없으면 매출을 숨긴다", () => {
    const options = parseAttributeVendorItemMap(
      loadFixture("vp-products-equal-price.txt"),
      CURRENT_PID,
    );

    const decision = decideDetailRevenue(
      options,
      undefined as unknown as number,
      false,
    );

    expect(decision).toEqual({ hidden: true, reason: "NO_DATA" });
  });

  it("유효 옵션이 하나뿐이면 그 쿠폰가로 매출을 표시한다", () => {
    const singleOption: OptionPrice[] = [
      { itemId: 1, vendorItemId: 2, salePrice: 20000, couponPrice: 19000, soldOut: false },
    ];

    const decision = decideDetailRevenue(singleOption, 50, false);

    expect(decision).toEqual({ revenue: 950000, hidden: false });
  });
});

describe("이름에 따옴표(인치 표기) 포함 옵션", () => {
  // 브라우저가 __next_f 를 script textContent 로 직렬화할 때의 이중 이스케이프를 재현한다.
  // (JSON 직렬화 → JS 문자열 리터럴 인코딩: 백슬래시/따옴표를 한 번 더 이스케이프)
  function toFlightScript(payload: unknown): string {
    const json = JSON.stringify(payload);
    const jsStringBody = json.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `<script>self.__next_f.push([1, "${jsStringBody}"])</script>`;
  }

  it('옵션 이름에 인치 따옴표(27")가 있어도 옵션을 드롭하지 않고 파싱한다', () => {
    const text = toFlightScript({
      atfData: {
        options: {
          attributeVendorItemMap: {
            "100:201": {
              itemId: 33333333301,
              vendorItemId: 44444444401,
              itemName: '27" 커브드 게이밍 모니터, 블랙',
              soldOut: false,
              apiUrlMap: {
                addToCartUrl:
                  "coupang://addCart?itemId=33333333301&productId=9386274081&vendorItemId=44444444401&price=289000",
              },
              quantityBase: [
                {
                  price: {
                    salePrice: "299,000",
                    couponPrice: "289,000",
                    finalPrice: "289,000",
                  },
                },
              ],
            },
          },
        },
      },
    });

    const options = parseAttributeVendorItemMap(text, CURRENT_PID);

    expect(options).toHaveLength(1);
    expect(options[0].optionName).toBe('27" 커브드 게이밍 모니터, 블랙');
    expect(options[0].couponPrice).toBe(289000);
  });
});

describe("상세 매출 결정 — 2소스(__next_f 우선, network 폴백)", () => {
  const nf = (couponPrice: number, i = 0): OptionPrice => ({
    itemId: 1 + i,
    vendorItemId: 2 + i,
    salePrice: couponPrice,
    couponPrice,
    soldOut: false,
  });
  const qi = (salePrice: number, i = 0): OptionPriceInfo => ({
    itemId: 100 + i,
    vendorItemId: 200 + i,
    salePrice,
    productUrl: "https://example.test",
  });

  it("__next_f 옵션이 있으면 그 쿠폰가로 계산하고 network 옵션가는 무시한다", () => {
    const decision = decideDetailRevenueWithSources(
      [nf(24900), nf(24900, 1)],
      [qi(10580), qi(14520, 1)],
      100,
    );

    expect(decision).toEqual({ revenue: 2490000, hidden: false });
  });

  it("__next_f 쿠폰가가 상이하면 network 가 동일가여도 매출을 숨긴다", () => {
    const decision = decideDetailRevenueWithSources(
      [nf(24900), nf(25400, 1)],
      [qi(24900), qi(24900, 1)],
      100,
    );

    expect(decision).toEqual({ hidden: true, reason: "PRICE_DIFF" });
  });

  it("__next_f 옵션이 없고 network 옵션가가 모두 같으면 그 값으로 매출을 계산한다", () => {
    const decision = decideDetailRevenueWithSources(
      [],
      [qi(24900), qi(24900, 1)],
      100,
    );

    expect(decision).toEqual({ revenue: 2490000, hidden: false });
  });

  it("__next_f 옵션이 없고 network 옵션가가 상이하면 매출을 숨긴다", () => {
    const decision = decideDetailRevenueWithSources(
      [],
      [qi(10580), qi(14520, 1)],
      100,
    );

    expect(decision).toEqual({ hidden: true, reason: "PRICE_DIFF" });
  });

  it("두 소스 모두 옵션이 없으면 매출을 숨긴다", () => {
    const decision = decideDetailRevenueWithSources([], null, 100);

    expect(decision).toEqual({ hidden: true, reason: "NO_DATA" });
  });

  it("판매량이 유한하지 않으면 매출을 숨긴다", () => {
    const decision = decideDetailRevenueWithSources([], [qi(24900)], Number.NaN);

    expect(decision).toEqual({ hidden: true, reason: "NO_DATA" });
  });
});
