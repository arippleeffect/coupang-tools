import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  fetchAndInjectProductInfo,
  invalidateDetailRequest,
  notifyDetailNavigation,
  setupLazyProductInfo,
} from "./index";
import {
  injectEmptyProductInfo,
  injectFailProductInfo,
  injectLoadingProductInfo,
  injectLoginRequiredProductInfo,
  injectProductInfoAfterHeader,
} from "./injector";
import { fetchSingleProduct } from "@/modules/api/client";
import { validateLicenseOnAction } from "@/modules/core/license-validator";
import { showErrorToast } from "./toast-error";
import { getInPageOptionPrices } from "@/modules/features/option-price/in-page-source";
import { validateOptionPrices } from "@/modules/features/price-validation";
import type { WingProxyItem } from "@/types";

// 큐 요청·라이선스 확인(background 경계)과 배너 주입·오류 토스트·페이지 옵션가 소스만 대역으로 둔다.
vi.mock("@/modules/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/api/client")>()),
  fetchSingleProduct: vi.fn(),
}));
vi.mock("./injector");
vi.mock("./toast-error", () => ({ showErrorToast: vi.fn() }));
vi.mock("@/modules/features/option-price/in-page-source", () => ({
  getInPageOptionPrices: vi.fn(() => []),
}));
vi.mock("@/modules/features/price-validation", () => ({
  validateOptionPrices: vi.fn(async () => null),
}));
vi.mock("@/modules/core/license-validator", () => ({
  validateLicenseOnAction: vi.fn(),
}));

const fetchSingle = vi.mocked(fetchSingleProduct);
const license = vi.mocked(validateLicenseOnAction);
const errorToast = vi.mocked(showErrorToast);

type Pending = {
  key: string;
  signal: AbortSignal;
  onAttempt?: (n: number) => void;
  resolve: (v: any) => void;
  reject: (e: unknown) => void;
};

let pending: Pending[];
let windowListeners: Array<[string, EventListenerOrEventListenerObject]>;

function product(overrides: Partial<WingProxyItem> = {}): WingProxyItem {
  return { iid: 11, pid: 1, brand: "브랜드", views28d: 100, sales28d: 10, ...overrides };
}

/** 접근 가능한 이름으로 버튼을 찾는다(role=button + 텍스트). */
function getButtonByName(name: string) {
  const button = Array.from(
    document.querySelectorAll<HTMLButtonElement>('button, [role="button"]'),
  ).find((el) => el.textContent?.trim() === name);
  if (!button) throw new Error(`button "${name}" not found`);
  return button;
}

/** 실제 실패 배너처럼 「다시 시도」 버튼을 그리는 대역 */
function renderFailBannerWithRetryButton() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "retry-btn";
  button.textContent = "다시 시도";
  document.querySelector(".prod-atf-contents")!.append(button);
  return true;
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function abortCallCount(signal: AbortSignal) {
  const seen = { calls: -1 };
  signal.addEventListener("abort", () => {
    seen.calls = fetchSingle.mock.calls.length;
  });
  return seen;
}

async function startOnProductA() {
  vi.useFakeTimers();
  history.replaceState({}, "", "/vp/products/1?itemId=A");
  setupLazyProductInfo();
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(injectFailProductInfo).mockReset();
  pending = [];
  fetchSingle.mockImplementation(
    (key, opts) =>
      new Promise((resolve, reject) => {
        pending.push({ key, signal: opts!.signal!, onAttempt: opts!.onAttempt, resolve, reject });
      }),
  );
  license.mockResolvedValue({ valid: true });
  document.body.innerHTML = '<div class="prod-atf-contents"></div>';
  windowListeners = [];
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type: string, listener: any, options?: any) => {
    windowListeners.push([type, listener]);
    add(type, listener, options);
  });
});

afterEach(() => {
  windowListeners.forEach(([type, listener]) => window.removeEventListener(type, listener));
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.innerHTML = "";
  history.replaceState({}, "", "/");
});

describe("상세 요청 이어받기", () => {
  it("같은 상품을 다시 요청하면 새 요청이 먼저 큐에 붙은 뒤 이전 요청이 취소된다", () => {
    void fetchAndInjectProductInfo("A");
    const first = abortCallCount(pending[0].signal);

    void fetchAndInjectProductInfo("A");

    expect(first.calls).toBe(2);
    expect(pending[1].signal.aborted).toBe(false);
  });

  it("최신 요청이 성공하면 상세 지표를 주입한다", async () => {
    void fetchAndInjectProductInfo("A");

    pending[0].resolve(product());
    await flush();

    expect(injectProductInfoAfterHeader).toHaveBeenCalledTimes(1);
  });

  it("상세 지표에는 브랜드 · 조회수 · 판매량 · 전환율 · 매출이 그대로 보인다", async () => {
    vi.mocked(getInPageOptionPrices).mockReturnValueOnce([
      { itemId: 1, vendorItemId: 2, salePrice: 1000, couponPrice: 900, soldOut: false },
    ]);
    void fetchAndInjectProductInfo("A");

    pending[0].resolve(product());
    await flush();

    expect(vi.mocked(injectProductInfoAfterHeader).mock.calls[0][0]).toMatchObject({
      itemId: 11,
      brand: "브랜드",
      views28d: 100,
      sales28d: 10,
      rateText: "10.00%",
      revenueHidden: false,
      totalSales: "9,000원",
    });
  });

  it("상품 화면이고 응답에 가격(price)이 있으면 그 가격으로 옵션가 검증을 요청한다", async () => {
    history.replaceState({}, "", "/vp/products/1?vendorItemId=77");
    void fetchAndInjectProductInfo("A");

    pending[0].resolve(product({ price: 12_300 }));
    await flush();

    expect(vi.mocked(validateOptionPrices).mock.calls).toEqual([["1", "77", 12_300]]);
  });

  it("응답에 가격(price)이 없으면 옵션가 검증을 요청하지 않는다", async () => {
    history.replaceState({}, "", "/vp/products/1?vendorItemId=77");
    void fetchAndInjectProductInfo("A");

    pending[0].resolve(product());
    await flush();

    expect(validateOptionPrices).not.toHaveBeenCalled();
  });

  it("조회수(views28d)가 없으면 전환율은 「-」 다", async () => {
    void fetchAndInjectProductInfo("A");

    pending[0].resolve(product({ views28d: undefined }));
    await flush();

    expect(vi.mocked(injectProductInfoAfterHeader).mock.calls[0][0]).toMatchObject({ rateText: "-" });
  });

  it("판매량(sales28d)이 없으면 매출을 숨기고 사유는 데이터 없음(NO_DATA)이다", async () => {
    vi.mocked(getInPageOptionPrices).mockReturnValueOnce([
      { itemId: 1, vendorItemId: 2, salePrice: 1000, couponPrice: 900, soldOut: false },
    ]);
    void fetchAndInjectProductInfo("A");

    pending[0].resolve(product({ sales28d: undefined }));
    await flush();

    expect(vi.mocked(injectProductInfoAfterHeader).mock.calls[0][0]).toMatchObject({
      revenueHidden: true,
      revenueHiddenReason: "NO_DATA",
      totalSales: undefined,
    });
  });
});

describe("상세 요청 재시도 회차", () => {
  it("최신 요청의 재시도 회차가 알려지면 로딩 배너에 그 회차를 표시한다", () => {
    void fetchAndInjectProductInfo("A");

    pending[0].onAttempt?.(2);

    expect(injectLoadingProductInfo).toHaveBeenCalledWith(2);
  });
});

describe("상세 요청 무효화", () => {
  it("취소하며 무효화하면 요청이 큐에서 빠지고 늦게 온 회차·응답은 화면에 반영되지 않는다", async () => {
    void fetchAndInjectProductInfo("A");
    const first = pending[0];

    invalidateDetailRequest({ abort: true });
    first.onAttempt?.(2);
    first.resolve(product());
    await flush();

    expect(first.signal.aborted).toBe(true);
    expect(injectLoadingProductInfo).not.toHaveBeenCalled();
    expect(injectProductInfoAfterHeader).not.toHaveBeenCalled();
  });

  it("취소하며 무효화된 요청이 오류로 끝나도 실패 배너를 띄우지 않는다", async () => {
    void fetchAndInjectProductInfo("A");
    const first = pending[0];

    invalidateDetailRequest({ abort: true });
    first.reject({ ok: false, code: "CANCELLED", message: "요청을 중지했습니다." });
    await flush();

    expect(injectFailProductInfo).not.toHaveBeenCalled();
  });

  it("취소 없이 무효화하면 요청은 살아 있고 늦게 온 응답만 버려진다", async () => {
    void fetchAndInjectProductInfo("A");
    const first = pending[0];

    invalidateDetailRequest({ abort: false });
    first.resolve(product());
    await flush();

    expect(first.signal.aborted).toBe(false);
    expect(injectProductInfoAfterHeader).not.toHaveBeenCalled();
  });
});

describe("상세 요청 실패 표시", () => {
  it.each(["QUEUE_DISCONNECTED", "CANCELLED"])(
    "%s 로 끝나면 토스트 없이 실패 배너와 재시도 버튼을 보여 주고, 버튼을 누르면 다시 요청한다",
    async (code) => {
      vi.mocked(injectFailProductInfo).mockImplementation(renderFailBannerWithRetryButton);
      void fetchAndInjectProductInfo("A");

      pending[0].reject({ ok: false, code, message: "중단" });
      await flush();
      getButtonByName("다시 시도").click();

      expect(injectFailProductInfo).toHaveBeenCalledWith("A");
      expect(errorToast).not.toHaveBeenCalled();
      expect(fetchSingle).toHaveBeenLastCalledWith("A", expect.anything());
      expect(fetchSingle).toHaveBeenCalledTimes(2);
    },
  );

  it("요청 과다로 끝나면 실패 배너와 함께 오류 토스트를 한 번 띄운다", async () => {
    void fetchAndInjectProductInfo("A");

    pending[0].reject({ ok: false, code: "RATE_LIMITED", message: "요청이 많아 잠시 후 다시 시도해주세요." });
    await flush();

    expect(injectFailProductInfo).toHaveBeenCalledWith("A");
    expect(errorToast).toHaveBeenCalledTimes(1);
  });

  it("라이선스 확인 실패로 끝나면 라이선스 안내 토스트를 한 번 띄우고 로그인 배너는 보이지 않는다", async () => {
    void fetchAndInjectProductInfo("A");

    pending[0].reject({ ok: false, code: "LICENSE_INVALID", message: "라이선스 확인이 필요합니다. 다시 인증해 주세요." });
    await flush();

    expect(injectFailProductInfo).toHaveBeenCalledWith("A");
    expect(errorToast.mock.calls).toEqual([["라이선스 확인이 필요합니다. 다시 인증해 주세요."]]);
    expect(injectLoginRequiredProductInfo).not.toHaveBeenCalled();
  });

  it("쿠팡윙 로그인이 없으면 로그인 필요 배너를 보여 준다", async () => {
    void fetchAndInjectProductInfo("A");

    pending[0].reject({ ok: false, code: "NO_XSRF_TOKEN", message: "새 탭에서 쿠팡윙 로그인을 해주세요" });
    await flush();

    expect(injectLoginRequiredProductInfo).toHaveBeenCalledTimes(1);
  });

  it("매칭 상품이 없으면 빈 결과 배너를 보여 준다", async () => {
    void fetchAndInjectProductInfo("A");

    pending[0].reject({ code: "EMPTY", message: "없음" });
    await flush();

    expect(injectEmptyProductInfo).toHaveBeenCalledTimes(1);
  });
});

describe("상세 페이지 soft-nav", () => {
  function detailRoot() {
    return document.querySelector<HTMLElement>(".prod-atf-contents")!;
  }

  async function startOnProduct(path: string) {
    vi.useFakeTimers();
    history.replaceState({}, "", path);
    setupLazyProductInfo();
    await vi.advanceTimersByTimeAsync(0);
    return pending[0];
  }

  it("같은 상품으로 hashchange·popstate 가 와도 진행 중 요청을 바로 취소하지 않는다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");

    window.dispatchEvent(new PopStateEvent("popstate"));

    expect(first.signal.aborted).toBe(false);
  });

  it("같은 상품으로 다시 요청하면 새 요청이 큐에 붙은 뒤에 이전 요청이 취소된다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    const seen = abortCallCount(first.signal);

    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(100);

    expect(seen.calls).toBe(2);
  });

  it("다른 상품으로 바뀌면 진행 중 요청을 바로 취소한다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    history.pushState({}, "", "/vp/products/2?itemId=B");

    window.dispatchEvent(new PopStateEvent("popstate"));

    expect(first.signal.aborted).toBe(true);
  });

  it("다시 요청하려는데 현재 상품 id 를 못 찾으면 이전 요청을 취소한다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    history.pushState({}, "", "/other");

    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(1000);

    expect(first.signal.aborted).toBe(true);
  });

  it("다시 요청하려는데 라이선스가 유효하지 않으면 이전 요청을 취소한다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    license.mockResolvedValue({ valid: false, reason: "NOT_FOUND" });
    // 라이선스 배너 주입부의 기존 앵커 조회(querySelector(""))가 jsdom 에서 throw 하므로
    // 상세 컨테이너가 사라진 화면으로 둔다(배너 주입은 조기 종료).
    document.body.innerHTML = "";

    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(100);

    expect(first.signal.aborted).toBe(true);
  });

  it("다른 상품으로 바뀐 뒤 상세 영역이 바뀌면 진행 중 요청을 바로 취소한다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    history.pushState({}, "", "/vp/products/2?itemId=B");

    detailRoot().append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(0);

    expect(first.signal.aborted).toBe(true);
  });

  it("상세 영역 변경 뒤 상품이 바뀌었으면 새 상품을 요청하고 이전 요청을 취소한다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    history.pushState({}, "", "/vp/products/2?itemId=B");

    detailRoot().append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(300);

    expect(fetchSingle).toHaveBeenLastCalledWith("B", expect.anything());
    expect(first.signal.aborted).toBe(true);
  });

  it("상세 영역 변경 뒤 같은 상품이면 새 요청이 큐에 붙은 뒤에 이전 요청이 취소된다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    const seen = abortCallCount(first.signal);

    detailRoot().append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(300);

    expect(seen.calls).toBe(2);
  });

  it("상세 영역 변경 뒤 현재 상품 id 를 못 찾으면 이전 요청을 취소한다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    history.pushState({}, "", "/other");

    detailRoot().append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(1000);

    expect(first.signal.aborted).toBe(true);
  });

  it("상품 화면에서 상품 id 가 없는 화면으로 바뀐 뒤 상세 영역이 바뀌면 진행 중 요청을 취소한다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    const banner = document.createElement("div");
    banner.className = "ct-prodinfo";
    detailRoot().append(banner);
    await vi.advanceTimersByTimeAsync(300);
    history.pushState({}, "", "/other");

    detailRoot().append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(300);

    expect(first.signal.aborted).toBe(true);
  });

  it.each([
    ["다른 상품으로", "/vp/products/2?itemId=B"],
    ["상품 id 가 없는 화면으로", "/other"],
  ])(
    "상세 컨테이너가 떨어져 나간 뒤 %s 이동했다는 알림이 오면 진행 중 요청을 취소한다",
    async (_name, path) => {
      const first = await startOnProduct("/vp/products/1?itemId=A");
      detailRoot().remove();
      history.pushState({}, "", path);

      notifyDetailNavigation();

      expect(first.signal.aborted).toBe(true);
    },
  );

  it("상세 영역 변경 뒤 라이선스가 유효하지 않으면 이전 요청을 취소한다", async () => {
    const first = await startOnProduct("/vp/products/1?itemId=A");
    license.mockResolvedValue({ valid: false, reason: "NOT_FOUND" });
    const root = detailRoot();
    root.append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(0);
    // 라이선스 배너 주입부의 기존 앵커 조회(querySelector(""))가 jsdom 에서 throw 하므로
    // 상세 컨테이너가 문서에서 빠진 화면으로 둔다(배너 주입은 조기 종료).
    root.remove();

    await vi.advanceTimersByTimeAsync(300);

    expect(first.signal.aborted).toBe(true);
  });
});

describe("빠른 연속 이동 A→B→C 에서 늦게 끝난 이전 이동", () => {
  type LicenseResult = Awaited<ReturnType<typeof validateLicenseOnAction>>;

  function licenseCheck() {
    let resolve!: (v: LicenseResult) => void;
    const promise = new Promise<LicenseResult>((r) => (resolve = r));
    return { promise, resolve };
  }

  const byDomChange = async (path: string) => {
    history.pushState({}, "", path);
    document.querySelector(".prod-atf-contents")!.append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(300);
  };

  const byPopstate = async (path: string) => {
    history.pushState({}, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(300);
  };

  it.each([
    ["상세 영역 변경", byDomChange],
    ["popstate", byPopstate],
  ] as const)(
    "%s 경로: B 의 라이선스 확인이 C 보다 늦게 끝나도 C 요청이 마지막으로 살아 있고 B 는 요청하지 않는다",
    async (_name, navigate) => {
      await startOnProductA();
      const checkB = licenseCheck();
      const checkC = licenseCheck();
      license
        .mockImplementationOnce(() => checkB.promise)
        .mockImplementationOnce(() => checkC.promise);
      await navigate("/vp/products/2?itemId=B");
      await navigate("/vp/products/3?itemId=C");
      checkC.resolve({ valid: true });
      await vi.advanceTimersByTimeAsync(0);

      checkB.resolve({ valid: true });
      await vi.advanceTimersByTimeAsync(0);

      expect(pending.map((p) => p.key)).toEqual(["A", "C"]);
      expect(pending.at(-1)!.signal.aborted).toBe(false);
    },
  );
});

describe("새 상품 요청 준비 중에 이동 알림이 와도 새 상품을 요청", () => {
  it("상세 영역 변경 뒤 새 상품 id 를 기다리는 동안 알림이 오면 새 상품을 요청한다", async () => {
    await startOnProductA();
    history.pushState({}, "", "/vp/products/2");
    document.querySelector(".prod-atf-contents")!.append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(150);
    history.replaceState({}, "", "/vp/products/2?itemId=B");

    notifyDetailNavigation();
    await vi.advanceTimersByTimeAsync(1000);

    expect(pending.map((p) => p.key)).toEqual(["A", "B"]);
    expect(pending.at(-1)!.signal.aborted).toBe(false);
  });

  it("popstate 뒤 새 상품 요청을 시작하기 전에 알림이 오면 새 상품을 요청한다", async () => {
    await startOnProductA();
    history.pushState({}, "", "/vp/products/2?itemId=B");
    window.dispatchEvent(new PopStateEvent("popstate"));

    notifyDetailNavigation();
    await vi.advanceTimersByTimeAsync(1000);

    expect(pending.map((p) => p.key)).toEqual(["A", "B"]);
    expect(pending.at(-1)!.signal.aborted).toBe(false);
  });
});

describe("라이선스 확인 중 다른 상품으로 바뀐 것을 상세 영역 변경으로 바로 감지", () => {
  it("디바운스가 끝나기 전에 이전 상품의 라이선스 확인이 끝나도 이전 상품은 요청하지 않고 새 상품만 요청한다", async () => {
    vi.useFakeTimers();
    history.replaceState({}, "", "/vp/products/1?itemId=A");
    setupLazyProductInfo();
    await vi.advanceTimersByTimeAsync(0);
    let resolveB!: (v: { valid: boolean }) => void;
    license.mockImplementationOnce(() => new Promise((r) => (resolveB = r)));
    const root = document.querySelector(".prod-atf-contents")!;
    history.pushState({}, "", "/vp/products/2?itemId=B");
    root.append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(300);
    history.pushState({}, "", "/vp/products/3?itemId=C");
    root.append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(50);

    resolveB({ valid: true });
    await vi.advanceTimersByTimeAsync(300);

    expect(pending.map((p) => p.key)).toEqual(["A", "C"]);
    expect(pending.at(-1)!.signal.aborted).toBe(false);
  });
});
