import { describe, it, expect } from "vitest";
import { buildCaptureMessage } from "./page-network-patch";
import { QTY_INFO_CAPTURE_SOURCE } from "./quantity-info-capture";

// installPageNetworkInterceptor 의 monkey-patch glue(fetch/XHR 후킹)는
// 전역 네이티브 API 를 실시간으로 바꿔치기하는 통합 동작이라 고전파 유닛 범위 밖이다.
// 순수 판정 함수 buildCaptureMessage 만 유닛으로 검증한다.

describe("quantity-info 캡처 메시지 생성", () => {
  it("매칭 URL 이면 마커·id·payload 를 담은 메시지를 만든다", () => {
    const payload = { price: {}, moduleData: [] };

    const message = buildCaptureMessage(
      "https://www.coupang.com/next-api/products/quantity-info?productId=111&vendorItemId=222",
      payload,
    );

    expect(message).toEqual({
      source: QTY_INFO_CAPTURE_SOURCE,
      productId: "111",
      vendorItemId: "222",
      payload,
    });
  });

  it("경로가 다르면 null 을 반환한다", () => {
    const message = buildCaptureMessage(
      "https://www.coupang.com/next-api/products/other?productId=111&vendorItemId=222",
      { price: {} },
    );

    expect(message).toBeNull();
  });

  it("필수 파라미터가 없으면 null 을 반환한다", () => {
    const message = buildCaptureMessage(
      "https://www.coupang.com/next-api/products/quantity-info?productId=111",
      { price: {} },
    );

    expect(message).toBeNull();
  });
});
