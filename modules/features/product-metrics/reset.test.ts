import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resetMetricsPage } from "./reset";
import { createListRunController } from "./list-run";
import { ProductStore } from "@/modules/core/state";
import { fetchSingleProduct } from "@/modules/api/client";
import { fetchAndInjectProductInfo } from "@/modules/features/product-info";
import { SELECTORS } from "@/modules/constants/selectors";
import type { ProductState } from "@/types";

// 큐 요청은 background 경계(비관리 의존성)라 대역으로 두고, 상세 요청의 signal 을 받아 둔다.
vi.mock("@/modules/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/api/client")>()),
  fetchSingleProduct: vi.fn(),
}));

const fetchSingle = vi.mocked(fetchSingleProduct);

const card: ProductState = {
  dataId: "d1",
  productName: "상품",
  productId: "1",
  itemId: "11",
  status: "LOADING",
  type: "NORMAL",
};

beforeEach(() => {
  fetchSingle.mockReset();
  fetchSingle.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("목록 페이지 이동 정리", () => {
  it("지표보기 실행을 취소하고 카드·지표 상자·배너를 비우지만 상세 요청은 건드리지 않는다", () => {
    const store = new ProductStore();
    store.setProducts([card]);
    const runs = createListRunController();
    const run = runs.start();
    const box = document.createElement("div");
    box.className = SELECTORS.CT_METRICS.slice(1);
    document.body.append(box);
    const resetBanner = vi.fn();
    void fetchAndInjectProductInfo("A");
    const detailSignal = fetchSingle.mock.calls[0][1]!.signal!;

    resetMetricsPage(store, runs, resetBanner);

    expect(run.signal.aborted).toBe(true);
    expect(store.getState()).toEqual([]);
    expect(document.querySelector(SELECTORS.CT_METRICS)).toBeNull();
    expect(resetBanner).toHaveBeenCalledTimes(1);
    expect(detailSignal.aborted).toBe(false);
  });
});
