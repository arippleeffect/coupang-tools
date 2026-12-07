import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { wireMetricsContent } from "./content-wiring";
import { createListRunController } from "./product-metrics/list-run";
import { ProductStore } from "@/modules/core/state";
import { fetchSingleProduct } from "@/modules/api/client";
import { showLoginToast } from "@/modules/features/login/login-handler";
import { handleVendorReturnExport } from "@/modules/features/excel-export";
import { MESSAGE_TYPE, type ProductState } from "@/types";

// 큐 요청(background 경계)과 로그인 토스트·엑셀 반출만 대역으로 둔다.
// 카드 그리기·대기 안내·지표보기 실행 같은 화면 쪽 배선은 deps 로 받는다.
vi.mock("@/modules/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/api/client")>()),
  fetchSingleProduct: vi.fn(),
}));
vi.mock("@/modules/features/login/login-handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/features/login/login-handler")>()),
  showLoginToast: vi.fn(),
}));
vi.mock("@/modules/features/excel-export", () => ({
  handleVendorReturnExport: vi.fn(async () => {}),
}));

const fetchSingle = vi.mocked(fetchSingleProduct);
const loginToast = vi.mocked(showLoginToast);
const vendorReturnExport = vi.mocked(handleVendorReturnExport);

const card: ProductState = {
  dataId: "d1",
  productName: "상품",
  productId: "1",
  itemId: "11",
  status: "FAIL",
  type: "NORMAL",
};

function setup() {
  const store = new ProductStore();
  const runs = createListRunController();
  const deps = {
    ctx: {} as any,
    store,
    runs,
    client: { subscribeStatus: vi.fn(() => () => {}), cancelAll: vi.fn(), request: vi.fn() },
    renderProductBox: vi.fn(),
    updateBanner: vi.fn(),
    resetBanner: vi.fn(),
    mountQueueStatus: vi.fn(() => () => {}),
    handleViewProductMetrics: vi.fn(async () => {}),
    renderErrorToast: vi.fn(async () => {}),
    notifyDetailNavigation: vi.fn(),
  };
  return { store, runs, deps };
}

function retryClick(dataId: string) {
  return {
    currentTarget: { getAttribute: (name: string) => (name === "data-dataid" ? dataId : null) },
  } as any;
}

beforeEach(() => {
  fetchSingle.mockReset();
  loginToast.mockReset();
  vendorReturnExport.mockClear();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("목록 페이지 content 배선", () => {
  it("배선하면 대기 안내 상자를 한 번 붙인다", () => {
    const { deps } = setup();

    wireMetricsContent(deps);

    expect(deps.mountQueueStatus).toHaveBeenCalledTimes(1);
  });

  it("카드가 바뀌면 그려진 재시도 버튼이 현재 실행의 signal 로 카드 요청 키를 다시 요청한다", async () => {
    const { store, runs, deps } = setup();
    wireMetricsContent(deps);
    const run = runs.start();
    fetchSingle.mockResolvedValue({ itemId: 11, productId: 1, pvLast28Day: 1, salesLast28d: 1 } as any);
    store.setProducts([card]);
    const onRetry = deps.renderProductBox.mock.calls.at(-1)![1] as (e: any) => Promise<void>;

    await onRetry(retryClick("d1"));

    expect(fetchSingle).toHaveBeenLastCalledWith(
      "11",
      expect.objectContaining({ signal: run.signal }),
    );
  });

  it("카드가 바뀌면 배너도 바뀐 카드 목록으로 다시 그린다", () => {
    const { store, deps } = setup();
    wireMetricsContent(deps);

    store.setProducts([card]);

    expect(deps.updateBanner).toHaveBeenLastCalledWith(deps.ctx, [card]);
  });

  it("목록 페이지 이동 알림을 받으면 토큰이 없어도 로그인 안내 없이 지표보기 실행을 취소하고 카드·배너를 비운다", async () => {
    const { store, runs, deps } = setup();
    const { onMessage } = wireMetricsContent(deps);
    const run = runs.start();
    store.setProducts([card]);

    await onMessage({ type: MESSAGE_TYPE.EXCEL_DOWNLOAD_BANNER_INIT });

    expect(run.signal.aborted).toBe(true);
    expect(store.getState()).toEqual([]);
    expect(deps.resetBanner).toHaveBeenCalledTimes(1);
    expect(loginToast).not.toHaveBeenCalled();
  });

  it("페이지 이동 알림을 받으면 상세 화면에도 이동을 한 번 알린다", async () => {
    const { deps } = setup();
    const { onMessage } = wireMetricsContent(deps);

    await onMessage({ type: MESSAGE_TYPE.EXCEL_DOWNLOAD_BANNER_INIT });

    expect(deps.notifyDetailNavigation).toHaveBeenCalledTimes(1);
  });

  it("지표보기 요청을 받으면 같은 실행 단위로 지표보기를 시작한다", async () => {
    const { store, runs, deps } = setup();
    const { onMessage } = wireMetricsContent(deps);

    await onMessage({ type: MESSAGE_TYPE.VIEW_PRODUCT_METRICS, token: { value: "t" } });

    expect(deps.handleViewProductMetrics).toHaveBeenCalledWith(
      store,
      deps.renderErrorToast,
      deps.ctx,
      runs,
    );
  });

  it("라이선스가 일시 중지됐다는 알림을 받으면 오류 토스트를 띄운다", async () => {
    const { deps } = setup();
    const { onMessage } = wireMetricsContent(deps);

    await onMessage({ type: MESSAGE_TYPE.LICENSE_INVALID, reason: "SUSPENDED" });

    expect(deps.renderErrorToast).toHaveBeenCalledWith(
      deps.ctx,
      expect.stringContaining("일시 중지"),
      "LICENSE_SUSPENDED",
    );
  });

  it.each([
    ["DEVICE_MISMATCH", "다른 기기", "DEVICE_MISMATCH"],
    ["NOT_FOUND", "활성화가 필요", "LICENSE_REQUIRED"],
  ])("라이선스 무효 사유가 %s 면 그에 맞는 오류 토스트를 띄운다", async (reason, text, code) => {
    const { deps } = setup();
    const { onMessage } = wireMetricsContent(deps);

    await onMessage({ type: MESSAGE_TYPE.LICENSE_INVALID, reason });

    expect(deps.renderErrorToast).toHaveBeenCalledWith(
      deps.ctx,
      expect.stringContaining(text),
      code,
    );
  });

  it("로켓그로스 반출 요청을 받으면 엑셀 반출만 하고 지표보기는 시작하지 않는다", async () => {
    const { deps } = setup();
    const { onMessage } = wireMetricsContent(deps);

    await onMessage({ type: MESSAGE_TYPE.ROCKETGROSS_EXPORT_EXCEL });

    expect(vendorReturnExport).toHaveBeenCalledTimes(1);
    expect(deps.handleViewProductMetrics).not.toHaveBeenCalled();
    expect(loginToast).not.toHaveBeenCalled();
  });

  it("카탈로그 매칭 제한 알림을 받으면 제한 안내 토스트만 띄우고 지표보기는 시작하지 않는다", async () => {
    const { deps } = setup();
    const { onMessage } = wireMetricsContent(deps);

    await onMessage({ type: MESSAGE_TYPE.SEARCH_RESTRICTED });

    expect(deps.renderErrorToast).toHaveBeenCalledWith(
      deps.ctx,
      expect.stringContaining("상품 검색을 일시 제한"),
      "SEARCH_RESTRICTED",
    );
    expect(deps.handleViewProductMetrics).not.toHaveBeenCalled();
    expect(loginToast).not.toHaveBeenCalled();
  });

  it("쿠팡윙 토큰 없이 지표보기 요청을 받으면 로그인 안내를 띄우고 지표보기를 시작하지 않는다", async () => {
    const { deps } = setup();
    const { onMessage } = wireMetricsContent(deps);

    await onMessage({ type: MESSAGE_TYPE.VIEW_PRODUCT_METRICS, token: null });

    expect(loginToast).toHaveBeenCalledTimes(1);
    expect(deps.handleViewProductMetrics).not.toHaveBeenCalled();
  });
});
