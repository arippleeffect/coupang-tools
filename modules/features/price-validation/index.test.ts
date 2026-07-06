import { describe, it, expect, vi, beforeEach } from "vitest";

// Coupang quantity-info 는 우리 통제 밖 외부(비관리) 의존성 → 캡처 경계만 대역화한다.
vi.mock("@/modules/features/option-price/quantity-info-capture", () => ({
  waitForQuantityInfo: vi.fn(),
}));

import { waitForQuantityInfo } from "@/modules/features/option-price/quantity-info-capture";
import { validateOptionPrices } from "./index";

const mockWait = vi.mocked(waitForQuantityInfo);

function optionListResponse(finalPrices: string[]) {
  return {
    price: {},
    moduleData: [
      {
        items: finalPrices.map((finalPrice, i) => ({
          itemBasicInfo: {
            itemId: 100 + i,
            vendorItemId: 200 + i,
            itemName: `옵션${i}`,
          },
          priceInfo: { finalPrice },
          stockInfo: { soldOut: false },
        })),
      },
    ],
  };
}

describe("옵션 가격 검증", () => {
  beforeEach(() => {
    mockWait.mockReset();
  });

  it("옵션가가 모두 같아도 옵션 목록을 반환한다(폴백 계산용)", async () => {
    mockWait.mockResolvedValue(
      optionListResponse(["24,900원", "24,900원"]) as never,
    );

    const result = await validateOptionPrices("7118759594", "84982224106", 24900);

    expect(result?.hasPriceDifference).toBe(false);
    expect(result?.options.map((o) => o.salePrice)).toEqual([24900, 24900]);
  });

  it("옵션가가 상이하면 차이 플래그와 옵션 목록을 함께 반환한다", async () => {
    mockWait.mockResolvedValue(
      optionListResponse(["10,580원", "14,520원"]) as never,
    );

    const result = await validateOptionPrices("7576611924", "89580174893", 14520);

    expect(result?.hasPriceDifference).toBe(true);
    expect(result?.options.map((o) => o.salePrice)).toEqual([10580, 14520]);
  });

  it("품절 옵션은 제외되어 나머지 재고 옵션이 동일가면 가격 차이로 판정하지 않는다", async () => {
    mockWait.mockResolvedValue({
      price: {},
      moduleData: [
        {
          items: [
            {
              itemBasicInfo: { itemId: 100, vendorItemId: 200, itemName: "옵션0" },
              priceInfo: { finalPrice: "24,900원" },
              stockInfo: { soldOut: false },
            },
            {
              itemBasicInfo: { itemId: 101, vendorItemId: 201, itemName: "옵션1" },
              priceInfo: { finalPrice: "24,900원" },
              stockInfo: { soldOut: false },
            },
            {
              itemBasicInfo: { itemId: 102, vendorItemId: 202, itemName: "옵션2(품절)" },
              priceInfo: { finalPrice: "9,900원" },
              stockInfo: { soldOut: true },
            },
          ],
        },
      ],
    } as never);

    const result = await validateOptionPrices("7118759594", "84982224106", 24900);

    expect(result?.hasPriceDifference).toBe(false);
    expect(result?.options.map((o) => o.salePrice)).toEqual([24900, 24900]);
  });

  it("moduleData 가 비어 옵션을 하나도 못 얻으면 null 을 반환한다", async () => {
    mockWait.mockResolvedValue({ price: {}, moduleData: [] } as never);

    const result = await validateOptionPrices("7118759594", "84982224106", 24900);

    expect(result).toBeNull();
  });
});
