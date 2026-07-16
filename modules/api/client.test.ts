import { describe, it, expect, vi } from "vitest";
import { fetchSingleProduct, fetchProducts } from "./client";

// background→content 메시지 경계에서 에러 code(특히 RATE_LIMITED)가 보존돼
// 그대로 throw 되는지 잠근다. retryOnRateLimit 은 이 throw 된 객체의 code 로
// 429 재시도 여부를 판정하므로, code 보존은 재시도 동작의 전제 계약이다.
function stubSendMessage(resp: unknown) {
  (globalThis as any).browser = {
    runtime: { sendMessage: vi.fn().mockResolvedValue(resp) },
  };
}

describe("client 에러 전파", () => {
  it("응답이 ok=false(RATE_LIMITED)면 fetchSingleProduct 는 code 를 보존해 throw 한다", async () => {
    stubSendMessage({ ok: false, code: "RATE_LIMITED", message: "요청 과다" });

    await expect(fetchSingleProduct("123")).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });

  it("응답이 ok=false(RATE_LIMITED)면 fetchProducts 도 code 를 보존해 throw 한다", async () => {
    stubSendMessage({ ok: false, code: "RATE_LIMITED", message: "요청 과다" });

    await expect(fetchProducts("키워드")).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });

  it("매칭 상품이 없으면 EMPTY 를 throw 한다(RATE_LIMITED 아님 → 재시도 대상 아님)", async () => {
    stubSendMessage({ ok: true, data: { result: [] } });

    await expect(fetchSingleProduct("123")).rejects.toMatchObject({
      code: "EMPTY",
    });
  });
});
