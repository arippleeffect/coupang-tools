import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  QTY_INFO_CAPTURE_SOURCE,
  matchQuantityInfoUrl,
  installQuantityInfoCapture,
  getCapturedQuantityInfo,
  waitForQuantityInfo,
  clearQuantityInfoCache,
} from "./quantity-info-capture";

const sampleResponse = { price: {}, moduleData: [] };

function dispatchCapture(
  productId: string,
  vendorItemId: string,
  payload: unknown,
  source: string = QTY_INFO_CAPTURE_SOURCE,
) {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { source, productId, vendorItemId, payload },
    }),
  );
}

beforeEach(() => {
  clearQuantityInfoCache();
});

describe("quantity-info URL 매칭", () => {
  it("절대 URL 에서 productId·vendorItemId 를 추출한다", () => {
    const result = matchQuantityInfoUrl(
      "https://www.coupang.com/next-api/products/quantity-info?productId=111&vendorItemId=222",
    );

    expect(result).toEqual({ productId: "111", vendorItemId: "222" });
  });

  it("상대 URL 에서도 productId·vendorItemId 를 추출한다", () => {
    const result = matchQuantityInfoUrl(
      "/next-api/products/quantity-info?productId=111&vendorItemId=222",
    );

    expect(result).toEqual({ productId: "111", vendorItemId: "222" });
  });

  it("경로가 다르면 null 을 반환한다", () => {
    const result = matchQuantityInfoUrl(
      "https://www.coupang.com/next-api/products/other?productId=111&vendorItemId=222",
    );

    expect(result).toBeNull();
  });

  it("필수 파라미터가 없으면 null 을 반환한다", () => {
    const result = matchQuantityInfoUrl(
      "https://www.coupang.com/next-api/products/quantity-info?productId=111",
    );

    expect(result).toBeNull();
  });
});

describe("quantity-info 캡처 저장", () => {
  it("마커가 일치하는 message 를 저장해 조회할 수 있다", () => {
    installQuantityInfoCapture();

    dispatchCapture("111", "222", sampleResponse);

    expect(getCapturedQuantityInfo("111", "222")).toEqual(sampleResponse);
  });

  it("마커가 불일치하는 message 는 무시한다", () => {
    installQuantityInfoCapture();

    dispatchCapture("111", "222", sampleResponse, "other-source");

    expect(getCapturedQuantityInfo("111", "222")).toBeNull();
  });
});

describe("quantity-info 대기", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("호출 후 도착한 캡처로 resolve 한다", async () => {
    installQuantityInfoCapture();
    const pending = waitForQuantityInfo("111", "222");

    dispatchCapture("111", "222", sampleResponse);

    await expect(pending).resolves.toEqual(sampleResponse);
  });

  it("timeout 이 지나면 null 로 resolve 한다", async () => {
    vi.useFakeTimers();
    const pending = waitForQuantityInfo("111", "222", 2500);

    vi.advanceTimersByTime(2500);

    await expect(pending).resolves.toBeNull();
  });
});
