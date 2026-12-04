import { describe, it, expect, vi, beforeEach } from "vitest";
import { fetchSingleProduct, fetchProducts } from "./client";
import { wingQueueClient } from "@/modules/api/wing-queue-client";

// 큐 클라이언트는 background 포트 경계(비관리 의존성)라 대역으로 둔다.
// 실패 객체의 code 가 그대로 throw 돼야 호출처의 카드·배너 판정이 동작한다.
vi.mock("@/modules/api/wing-queue-client", () => ({
  wingQueueClient: { request: vi.fn() },
}));

const request = vi.mocked(wingQueueClient.request);

function product(itemId: number, productId: number) {
  return { itemId, productId, brandName: "브랜드", pvLast28Day: 10, salesLast28d: 2 };
}

function okResult(result: unknown[]) {
  return { ok: true as const, data: { result } as any };
}

beforeEach(() => {
  request.mockReset();
});

describe("큐 실패 결과 전파", () => {
  it.each(["RATE_LIMITED", "CANCELLED", "QUEUE_DISCONNECTED"] as const)(
    "단일 상품 조회가 %s 로 끝나면 그 code 를 그대로 던진다",
    async (code) => {
      request.mockResolvedValue({ ok: false, code, message: "m", error: "m" });

      const result = fetchSingleProduct("123");

      await expect(result).rejects.toMatchObject({ code });
    },
  );

  it.each(["RATE_LIMITED", "CANCELLED", "QUEUE_DISCONNECTED"] as const)(
    "키워드 목록 조회가 %s 로 끝나면 그 code 를 그대로 던진다",
    async (code) => {
      request.mockResolvedValue({ ok: false, code, message: "m", error: "m" });

      const result = fetchProducts("키워드");

      await expect(result).rejects.toMatchObject({ code });
    },
  );
});

describe("단일 상품 매칭", () => {
  it("결과에 같은 itemId 가 없고 productId 도 없으면 EMPTY 를 던진다", async () => {
    request.mockResolvedValue(okResult([product(999, 888)]));

    const result = fetchSingleProduct("123");

    await expect(result).rejects.toMatchObject({ code: "EMPTY" });
  });

  it("결과에 같은 itemId 가 있으면 그 상품을 돌려준다", async () => {
    request.mockResolvedValue(okResult([product(1, 50), product(123, 51)]));

    const result = await fetchSingleProduct("123");

    expect(result).toMatchObject({ itemId: 123, productId: 51 });
  });

  it("itemId 가 없어도 같은 productId 가 있으면 그 상품을 돌려준다", async () => {
    request.mockResolvedValue(okResult([product(1, 777)]));

    const result = await fetchSingleProduct("777");

    expect(result).toMatchObject({ productId: 777 });
  });
});

describe("요청 옵션 전달", () => {
  it("단일 상품 조회는 onAttempt·signal 을 큐 요청에 그대로 넘긴다", async () => {
    request.mockResolvedValue(okResult([product(123, 1)]));
    const opts = { onAttempt: () => {}, signal: new AbortController().signal };

    await fetchSingleProduct("123", opts);

    expect(request).toHaveBeenCalledWith("123", opts);
  });

  it("키워드 목록 조회는 onAttempt·signal 을 큐 요청에 그대로 넘기고 결과 목록을 돌려준다", async () => {
    request.mockResolvedValue(okResult([product(1, 2)]));
    const opts = { onAttempt: () => {}, signal: new AbortController().signal };

    const result = await fetchProducts("키워드", opts);

    expect(request).toHaveBeenCalledWith("키워드", opts);
    expect(result).toHaveLength(1);
  });
});
