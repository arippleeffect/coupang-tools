import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleViewProductMetrics, createRetryHandler } from "./handler";
import { createListRunController } from "./list-run";
import { liElementsToProducts, getSearchKeywordFromUrl, getProductListElement } from "./parser";
import { ProductStore } from "@/modules/core/state";
import { fetchProducts, fetchSingleProduct } from "@/modules/api/client";
import { showLoginToast } from "@/modules/features/login/login-handler";
import { SELECTORS } from "@/modules/constants/selectors";
import type { ProductState, WingProxyItem } from "@/types";

// 큐 요청(background 경계)·목록 DOM 파싱·카드 렌더·로그인 토스트만 대역으로 둔다.
// 스토어와 실행 단위는 실제 인스턴스를 쓴다.
vi.mock("@/modules/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/api/client")>()),
  fetchProducts: vi.fn(),
  fetchSingleProduct: vi.fn(),
}));
vi.mock("./parser", () => ({
  getProductListElement: vi.fn(() => document.createElement("ul")),
  liElementsToProducts: vi.fn(),
  getSearchKeywordFromUrl: vi.fn(() => "키워드"),
}));
vi.mock("./renderer", () => ({
  renderProductBox: vi.fn(),
  initMetricsStyle: vi.fn(),
}));
vi.mock("@/modules/features/login/login-handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/features/login/login-handler")>()),
  showLoginToast: vi.fn(),
}));

const fetchList = vi.mocked(fetchProducts);
const fetchSingle = vi.mocked(fetchSingleProduct);
const parseCards = vi.mocked(liElementsToProducts);
const loginToast = vi.mocked(showLoginToast);
const searchKeyword = vi.mocked(getSearchKeywordFromUrl);

const ctx = {} as any;

function card(dataId: string, itemId: string | undefined, productId: string | undefined): ProductState {
  return {
    dataId,
    productName: `상품 ${dataId}`,
    productId: productId as string,
    itemId,
    status: "LOADING",
    type: "NORMAL",
    listCardPrice: 1000,
  };
}

function proxyItem(iid: number, pid: number, overrides: Partial<WingProxyItem> = {}): WingProxyItem {
  return { iid, pid, brand: "브랜드", views28d: 100, sales28d: 10, ...overrides };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function retryClick(dataId: string) {
  return {
    currentTarget: { getAttribute: (name: string) => (name === "data-dataid" ? dataId : null) },
  } as any;
}

function noDataIdClick() {
  return { currentTarget: { getAttribute: () => null } } as any;
}

function metricBoxes() {
  return document.querySelectorAll(SELECTORS.CT_METRICS);
}

function renderCardsWithMetricBoxes(dataIds: string[]) {
  document.body.replaceChildren(
    ...dataIds.map((dataId) => {
      const li = document.createElement("li");
      li.dataset.id = dataId;
      const box = document.createElement("div");
      box.className = SELECTORS.CT_METRICS.slice(1);
      li.append(box);
      return li;
    }),
  );
}

function statusOf(store: ProductStore) {
  return store.getState().map((p) => [p.dataId, p.status, p.retryAttempt]);
}

let store: ProductStore;
let runs: ReturnType<typeof createListRunController>;
let toast: ReturnType<typeof vi.fn<(ctx: any, message: string, code?: string) => Promise<void>>>;

beforeEach(() => {
  store = new ProductStore();
  runs = createListRunController();
  toast = vi.fn(async () => {});
  fetchList.mockReset();
  fetchSingle.mockReset();
  parseCards.mockReset();
  loginToast.mockReset();
  searchKeyword.mockReset();
  searchKeyword.mockReturnValue("키워드");
  parseCards.mockImplementation(() => [card("d1", "11", "1"), card("d2", "22", "2")]);
  renderCardsWithMetricBoxes(["d1", "d2"]);
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("지표보기 일괄 요청 실패", () => {
  it("이전 실행 카드가 로딩 중일 때 다시 눌러 목록을 못 읽으면 남은 카드가 모두 재시도 가능한 실패가 된다", async () => {
    fetchList.mockReturnValue(deferred<any>().promise);
    void handleViewProductMetrics(store, toast, ctx, runs);
    vi.mocked(getProductListElement).mockImplementationOnce(() => {
      throw { code: "NO_PRODUCT_LIST", message: "쿠팡 제품 리스트를 찾을 수 없습니다." };
    });

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(statusOf(store)).toEqual([
      ["d1", "FAIL", undefined],
      ["d2", "FAIL", undefined],
    ]);
  });

  it.each(["CANCELLED", "QUEUE_DISCONNECTED"])(
    "%s 로 끝나면 모든 카드가 재시도 가능한 실패가 되고 지표 상자와 화면에 토스트 없이 남는다",
    async (code) => {
      fetchList.mockRejectedValue({ ok: false, code, message: "중단" });

      await handleViewProductMetrics(store, toast, ctx, runs);

      expect(statusOf(store)).toEqual([
        ["d1", "FAIL", undefined],
        ["d2", "FAIL", undefined],
      ]);
      expect(metricBoxes()).toHaveLength(2);
      expect(toast).not.toHaveBeenCalled();
    },
  );

  it("요청 과다로 끝나면 모든 카드가 실패가 되고 토스트가 한 번 뜬다", async () => {
    fetchList.mockRejectedValue({ ok: false, code: "RATE_LIMITED", message: "요청 과다" });

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(statusOf(store)).toEqual([
      ["d1", "FAIL", undefined],
      ["d2", "FAIL", undefined],
    ]);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("쿠팡윙 로그인이 없으면 지표 상자를 지우고 로그인 안내를 띄우며 카드 목록을 비운다", async () => {
    fetchList.mockRejectedValue({
      ok: false,
      code: "NO_XSRF_TOKEN",
      message: "새 탭에서 쿠팡윙 로그인을 해주세요",
    });

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(metricBoxes()).toHaveLength(0);
    expect(loginToast).toHaveBeenCalledTimes(1);
    expect(store.getState()).toEqual([]);
  });

  it.each([
    ["검색 실패", { ok: false, code: "PRE_MATCHING_SEARCH_FAILED", message: "[500] 실패" }],
    ["예상 밖 오류", new Error("boom")],
  ])("%s 로 끝나면 모든 카드가 실패가 되고 토스트가 한 번 뜨며 로딩 카드가 남지 않는다", async (_label, error) => {
    fetchList.mockRejectedValue(error);

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(statusOf(store)).toEqual([
      ["d1", "FAIL", undefined],
      ["d2", "FAIL", undefined],
    ]);
    expect(toast).toHaveBeenCalledTimes(1);
  });
});

describe("지표보기 개별 요청", () => {
  it("빈 결과·중지·성공·예상 밖 오류가 섞여도 끝나면 각 카드가 결과 상태로 바뀌고 로딩 카드가 남지 않는다", async () => {
    parseCards.mockImplementation(() => [
      card("d1", "11", "1"),
      card("d2", "22", "2"),
      card("d3", "33", "3"),
      card("d4", "44", "4"),
    ]);
    fetchList.mockResolvedValue([]);
    fetchSingle.mockImplementation(async (key) => {
      if (key === "11") throw { code: "EMPTY", message: "없음" };
      if (key === "22") throw { ok: false, code: "CANCELLED", message: "요청을 중지했습니다." };
      if (key === "33") return proxyItem(33, 3);
      throw new Error("boom");
    });

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(statusOf(store)).toEqual([
      ["d1", "EMPTY", undefined],
      ["d2", "FAIL", undefined],
      ["d3", "COMPLETE", undefined],
      ["d4", "FAIL", undefined],
    ]);
  });

  it("쿠팡윙 로그인이 없으면 그 카드는 실패가 되고 로그인 안내가 뜬다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    fetchList.mockResolvedValue([]);
    fetchSingle.mockRejectedValue({
      ok: false,
      code: "NO_XSRF_TOKEN",
      message: "새 탭에서 쿠팡윙 로그인을 해주세요",
    });

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(statusOf(store)).toEqual([["d1", "FAIL", undefined]]);
    expect(loginToast).toHaveBeenCalled();
  });

  it("카드 여러 개가 모두 라이선스 확인 실패로 끝나도 라이선스 안내 토스트는 이번 실행에 한 번이다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1"), card("d2", "22", "2"), card("d3", "33", "3")]);
    fetchList.mockResolvedValue([]);
    fetchSingle.mockRejectedValue({
      ok: false,
      code: "LICENSE_INVALID",
      message: "라이선스 확인이 필요합니다. 다시 인증해 주세요.",
    });

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(toast.mock.calls).toEqual([
      [ctx, "라이선스 확인이 필요합니다. 다시 인증해 주세요.", "LICENSE_INVALID"],
    ]);
    expect(loginToast).not.toHaveBeenCalled();
  });

  it("옵션 ID 가 없거나 비어 있으면 상품 ID 로 요청하고, 둘 다 없으면 요청 없이 실패로 둔다", async () => {
    parseCards.mockImplementation(() => [
      card("d1", undefined, "P1"),
      card("d2", "", "P2"),
      card("d3", undefined, undefined),
    ]);
    fetchList.mockResolvedValue([]);
    fetchSingle.mockImplementation(async (key) =>
      proxyItem(0, Number(key.slice(1))),
    );

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(fetchSingle.mock.calls.map((call) => call[0])).toEqual(["P1", "P2"]);
    expect(statusOf(store)).toEqual([
      ["d1", "COMPLETE", undefined],
      ["d2", "COMPLETE", undefined],
      ["d3", "FAIL", undefined],
    ]);
  });

  it("재시도 회차가 알려지면 그 카드에 회차가 표시된다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    fetchList.mockResolvedValue([]);
    fetchSingle.mockImplementation((_key, opts) => {
      opts?.onAttempt?.(3);
      return new Promise(() => {});
    });

    void handleViewProductMetrics(store, toast, ctx, runs);

    await vi.waitFor(() => expect(statusOf(store)).toEqual([["d1", "LOADING", 3]]));
  });

  it("재시도 회차가 알려진 뒤 성공하면 회차 표시가 사라진다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    fetchList.mockResolvedValue([]);
    fetchSingle.mockImplementation(async (_key, opts) => {
      opts?.onAttempt?.(3);
      return proxyItem(11, 1);
    });

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(statusOf(store)).toEqual([["d1", "COMPLETE", undefined]]);
  });
});

describe("지표보기를 다시 시작했을 때", () => {
  it.each([
    ["성공", (d: ReturnType<typeof deferred<any>>) => d.resolve([proxyItem(11, 1)])],
    ["실패", (d: ReturnType<typeof deferred<any>>) => d.reject({ ok: false, code: "RATE_LIMITED", message: "요청 과다" })],
  ])("이전 실행의 늦은 일괄 %s 는 새 실행의 카드를 바꾸지 않는다", async (_label, settle) => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    const first = deferred<any>();
    fetchList.mockReturnValueOnce(first.promise).mockReturnValueOnce(new Promise(() => {}));
    const firstRun = handleViewProductMetrics(store, toast, ctx, runs);
    store.reset();
    void handleViewProductMetrics(store, toast, ctx, runs);

    settle(first);
    await firstRun;

    expect(statusOf(store)).toEqual([["d1", "LOADING", undefined]]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("새 목록 요청을 먼저 큐에 붙인 뒤 이전 실행의 요청을 취소한다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    let firstSignal: AbortSignal | undefined;
    let abortedAtSecondRequest: boolean | undefined;
    fetchList
      .mockImplementationOnce((_k, o) => {
        firstSignal = o?.signal;
        return new Promise(() => {});
      })
      .mockImplementationOnce(() => {
        abortedAtSecondRequest = firstSignal?.aborted;
        return new Promise(() => {});
      });
    void handleViewProductMetrics(store, toast, ctx, runs);
    void handleViewProductMetrics(store, toast, ctx, runs);

    expect(abortedAtSecondRequest).toBe(false);
    expect(firstSignal?.aborted).toBe(true);
  });

  it("이전 실행의 늦은 개별 성공은 새 실행의 카드를 바꾸지 않는다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    const single = deferred<any>();
    fetchList.mockResolvedValueOnce([]).mockReturnValueOnce(new Promise(() => {}));
    fetchSingle.mockReturnValueOnce(single.promise);
    const firstRun = handleViewProductMetrics(store, toast, ctx, runs);
    await vi.waitFor(() => expect(fetchSingle).toHaveBeenCalled());
    store.reset();
    void handleViewProductMetrics(store, toast, ctx, runs);

    single.resolve(proxyItem(11, 1));
    await firstRun;

    expect(statusOf(store)).toEqual([["d1", "LOADING", undefined]]);
  });
});

describe("카드 재시도 버튼", () => {
  it("현재 실행의 signal 과 카드 요청 키로 다시 요청한다", async () => {
    store.setProducts([card("d1", "", "P9")]);
    runs.start();
    const second = runs.start();
    fetchSingle.mockResolvedValue(proxyItem(0, 9));
    const onRetry = createRetryHandler(store, toast, ctx, runs);

    await onRetry(retryClick("d1"));

    expect(fetchSingle).toHaveBeenLastCalledWith(
      "P9",
      expect.objectContaining({ signal: second.signal }),
    );
    expect(statusOf(store)).toEqual([["d1", "COMPLETE", undefined]]);
  });

  it("현재 실행이 없으면 요청하지 않는다", async () => {
    store.setProducts([card("d1", "11", "1")]);
    const onRetry = createRetryHandler(store, toast, ctx, runs);

    await onRetry(retryClick("d1"));

    expect(fetchSingle).not.toHaveBeenCalled();
  });

  it.each([
    ["CANCELLED", 0],
    ["QUEUE_DISCONNECTED", 0],
    ["RATE_LIMITED", 1],
  ])("%s 로 끝나면 카드는 실패가 되고 토스트는 %i 번 뜬다", async (code, toastCount) => {
    store.setProducts([card("d1", "11", "1")]);
    runs.start();
    fetchSingle.mockRejectedValue({ ok: false, code, message: "실패" });
    const onRetry = createRetryHandler(store, toast, ctx, runs);

    await onRetry(retryClick("d1"));

    expect(statusOf(store)).toEqual([["d1", "FAIL", undefined]]);
    expect(toast).toHaveBeenCalledTimes(toastCount);
  });
});

describe("지표보기 일괄 요청 성공·진행", () => {
  it("조회수(views28d)가 없으면 전환율은 「-」 로 보인다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    fetchList.mockResolvedValue([proxyItem(11, 1, { views28d: undefined })]);

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(store.getState()[0].data).toMatchObject({ rate: "-", sales: 10 });
  });

  it("판매량(sales28d)이 없으면 매출을 계산하지 않는다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    fetchList.mockResolvedValue([proxyItem(11, 1, { sales28d: undefined })]);

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(store.getState()[0].data).toMatchObject({ totalSales: undefined, rate: "-" });
  });

  it("일괄 결과가 카드와 맞으면 그 카드는 지표가 채워진 완료 상태가 되고 개별 요청은 나가지 않는다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    fetchList.mockResolvedValue([proxyItem(11, 1)]);

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(store.getState()[0]).toMatchObject({
      status: "COMPLETE",
      retryAttempt: undefined,
      data: { brandName: "브랜드", pv: 100, sales: 10, totalSales: 10_000, rate: "10.00%" },
    });
    expect(fetchSingle).not.toHaveBeenCalled();
  });

  it("검색 키워드가 비어 있으면 요청 없이 지표 상자를 지우고 카드 목록을 비우며 키워드 오류 토스트를 한 번 띄운다", async () => {
    searchKeyword.mockReturnValue("");

    await handleViewProductMetrics(store, toast, ctx, runs);

    expect(fetchList).not.toHaveBeenCalled();
    expect(metricBoxes()).toHaveLength(0);
    expect(store.getState()).toEqual([]);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(ctx, expect.any(String), "NO_KEYWORD");
  });

  it("일괄 요청의 재시도 회차가 알려지면 모든 카드가 로딩 중이며 그 회차를 표시한다", async () => {
    fetchList.mockImplementation((_keyword, opts) => {
      opts?.onAttempt?.(3);
      return new Promise(() => {});
    });

    void handleViewProductMetrics(store, toast, ctx, runs);

    await vi.waitFor(() =>
      expect(statusOf(store)).toEqual([
        ["d1", "LOADING", 3],
        ["d2", "LOADING", 3],
      ]),
    );
  });
});

describe("이전 실행의 늦은 소식", () => {
  async function startRunWithPendingSingle() {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    const single = deferred<any>();
    let onAttempt: ((n: number) => void) | undefined;
    fetchList.mockResolvedValueOnce([]).mockReturnValueOnce(new Promise(() => {}));
    fetchSingle.mockImplementationOnce((_key, opts) => {
      onAttempt = opts?.onAttempt;
      return single.promise;
    });
    const firstRun = handleViewProductMetrics(store, toast, ctx, runs);
    await vi.waitFor(() => expect(fetchSingle).toHaveBeenCalled());
    store.reset();
    void handleViewProductMetrics(store, toast, ctx, runs);
    return { single, firstRun, onAttempt: onAttempt! };
  }

  it("늦은 개별 로그인 오류는 로그인 안내를 띄우지 않고 새 실행의 카드를 바꾸지 않는다", async () => {
    const { single, firstRun } = await startRunWithPendingSingle();

    single.reject({ ok: false, code: "NO_XSRF_TOKEN", message: "새 탭에서 쿠팡윙 로그인을 해주세요" });
    await firstRun;

    expect(loginToast).not.toHaveBeenCalled();
    expect(statusOf(store)).toEqual([["d1", "LOADING", undefined]]);
  });

  it("늦은 개별 라이선스 확인 실패는 새 실행에서 라이선스 안내 토스트를 띄우지 않는다", async () => {
    const { single, firstRun } = await startRunWithPendingSingle();

    single.reject({ ok: false, code: "LICENSE_INVALID", message: "라이선스 확인이 필요합니다. 다시 인증해 주세요." });
    await firstRun;

    expect(toast).not.toHaveBeenCalled();
  });

  it("늦은 재시도 회차는 새 실행의 카드에 표시되지 않는다", async () => {
    const { onAttempt } = await startRunWithPendingSingle();

    onAttempt(5);

    expect(statusOf(store)).toEqual([["d1", "LOADING", undefined]]);
  });

  it("늦은 일괄 결과가 와도 이전 실행은 개별 요청을 시작하지 않는다", async () => {
    parseCards.mockImplementation(() => [card("d1", "11", "1")]);
    const first = deferred<any>();
    fetchList.mockReturnValueOnce(first.promise).mockReturnValueOnce(new Promise(() => {}));
    const firstRun = handleViewProductMetrics(store, toast, ctx, runs);
    store.reset();
    void handleViewProductMetrics(store, toast, ctx, runs);

    first.resolve([]);
    await firstRun;

    expect(fetchSingle).not.toHaveBeenCalled();
  });
});

describe("개별 로그인 오류가 여러 카드에서 날 때", () => {
  afterEach(async () => {
    const actual = await vi.importActual<typeof import("@/modules/features/login/login-handler")>(
      "@/modules/features/login/login-handler",
    );
    actual.hideLoginToast();
  });

  it("화면에는 로그인 안내가 하나만 남는다", async () => {
    const actual = await vi.importActual<typeof import("@/modules/features/login/login-handler")>(
      "@/modules/features/login/login-handler",
    );
    loginToast.mockImplementation(actual.showLoginToast);
    fetchList.mockResolvedValue([]);
    fetchSingle.mockRejectedValue({
      ok: false,
      code: "NO_XSRF_TOKEN",
      message: "새 탭에서 쿠팡윙 로그인을 해주세요",
    });

    await handleViewProductMetrics(store, toast, ctx, runs);

    await vi.waitFor(() =>
      expect(
        Array.from(document.querySelectorAll("button")).filter((b) =>
          b.textContent?.includes("쿠팡윙 로그인"),
        ),
      ).toHaveLength(1),
    );
    expect(statusOf(store)).toEqual([
      ["d1", "FAIL", undefined],
      ["d2", "FAIL", undefined],
    ]);
  });
});

describe("카드 재시도 버튼 분기", () => {
  it.each([
    ["버튼에 카드 id 가 없으면", () => noDataIdClick(), [card("d1", "11", "1")]],
    ["스토어에 그 카드가 없으면", () => retryClick("zz"), [card("d1", "11", "1")]],
    ["카드에 요청 키가 없으면", () => retryClick("d1"), [card("d1", undefined, undefined)]],
  ])("%s 요청하지 않는다", async (_label, click, cards) => {
    store.setProducts(cards);
    runs.start();
    const onRetry = createRetryHandler(store, toast, ctx, runs);

    await onRetry(click());

    expect(fetchSingle).not.toHaveBeenCalled();
  });

  it("쿠팡윙 로그인이 없으면 카드는 실패가 되고 로그인 안내가 뜬다", async () => {
    store.setProducts([card("d1", "11", "1")]);
    runs.start();
    fetchSingle.mockRejectedValue({
      ok: false,
      code: "NO_XSRF_TOKEN",
      message: "새 탭에서 쿠팡윙 로그인을 해주세요",
    });
    const onRetry = createRetryHandler(store, toast, ctx, runs);

    await onRetry(retryClick("d1"));

    expect(statusOf(store)).toEqual([["d1", "FAIL", undefined]]);
    expect(loginToast).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalled();
  });

  it("매칭 상품이 없으면 카드는 빈 결과가 된다", async () => {
    store.setProducts([card("d1", "11", "1")]);
    runs.start();
    fetchSingle.mockRejectedValue({ code: "EMPTY", message: "없음" });
    const onRetry = createRetryHandler(store, toast, ctx, runs);

    await onRetry(retryClick("d1"));

    expect(statusOf(store)).toEqual([["d1", "EMPTY", undefined]]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("재시도 회차가 알려지면 그 카드에 회차가 표시된다", async () => {
    store.setProducts([card("d1", "11", "1")]);
    runs.start();
    fetchSingle.mockImplementation((_key, opts) => {
      opts?.onAttempt?.(4);
      return new Promise(() => {});
    });
    const onRetry = createRetryHandler(store, toast, ctx, runs);

    void onRetry(retryClick("d1"));

    await vi.waitFor(() => expect(statusOf(store)).toEqual([["d1", "LOADING", 4]]));
  });

  it.each([
    ["성공", (d: ReturnType<typeof deferred<any>>) => d.resolve(proxyItem(11, 1))],
    ["실패", (d: ReturnType<typeof deferred<any>>) => d.reject({ ok: false, code: "RATE_LIMITED", message: "요청 과다" })],
  ])("새 실행이 시작된 뒤 도착한 이전 실행의 재시도 %s 는 카드를 바꾸지 않고 토스트도 띄우지 않는다", async (_label, settle) => {
    store.setProducts([card("d1", "11", "1")]);
    runs.start();
    const pendingRetry = deferred<any>();
    fetchSingle.mockReturnValueOnce(pendingRetry.promise);
    const retried = createRetryHandler(store, toast, ctx, runs)(retryClick("d1"));
    runs.start();

    settle(pendingRetry);
    await retried;

    expect(statusOf(store)).toEqual([["d1", "LOADING", undefined]]);
    expect(toast).not.toHaveBeenCalled();
  });
});
