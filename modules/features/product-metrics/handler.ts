import { ProductStore } from "@/modules/core/state";
import {
  fetchProducts,
  fetchSingleProduct,
  calculateRate,
  calculateTotalSales,
} from "@/modules/api/client";
import {
  getProductListElement,
  liElementsToProducts,
  getSearchKeywordFromUrl,
} from "./parser";
import { renderProductBox, initMetricsStyle } from "./renderer";
import { showLoginToast } from "@/modules/features/login/login-handler";
import { toCardFailure } from "./failure";
import type { ListRunController } from "./list-run";
import type { CoupangProduct, ProductState } from "@/types";

type RenderErrorToast = (ctx: any, message: string, code?: string) => Promise<void>;

/** 카드 요청 키. 빈 문자열 itemId 도 건너뛰고 productId 로 요청한다. */
function productKey(p: ProductState): string | undefined {
  return p.itemId || p.productId || undefined;
}

function completeState(product: ProductState, matched: CoupangProduct): ProductState {
  return {
    ...product,
    status: "COMPLETE",
    retryAttempt: undefined,
    data: {
      brandName: matched.brandName,
      pv: matched.pvLast28Day,
      sales: matched.salesLast28d,
      totalSales: calculateTotalSales(matched.salesLast28d, product.listCardPrice),
      rate: calculateRate(matched.pvLast28Day, matched.salesLast28d),
    },
  };
}

/**
 * 상품 지표 보기 핸들러
 * @param store - 상품 스토어
 * @param renderErrorToast - 에러 토스트 렌더링 함수
 * @param ctx - 컨텍스트
 * @param runs - 지표보기 실행 단위(다시 누르면 이전 실행의 남은 요청을 취소한다)
 */
export async function handleViewProductMetrics(
  store: ProductStore,
  renderErrorToast: RenderErrorToast,
  ctx: any,
  runs: ListRunController,
) {
  const { generation, signal } = runs.start();
  const update = (product: ProductState) => {
    if (runs.isCurrent(generation)) store.updateProduct(product);
  };
  let products: ProductState[] = [];

  try {
    initMetricsStyle();

    const productListElement = getProductListElement();
    const liElements = productListElement?.getElementsByTagName("li");
    products = liElementsToProducts(liElements);

    store.setProducts(products);

    products.forEach((product) => {
      renderProductBox(
        product,
        createRetryHandler(store, renderErrorToast, ctx, runs),
      );
    });

    const keyword = getSearchKeywordFromUrl();
    if (!keyword) {
      throw {
        code: "NO_KEYWORD",
        message: "URL에 검색 키워드가 없습니다.",
      };
    }

    // 요청 과다 대기·재시도는 큐가 한다. 대기 중에는 로딩 카드에 "재시도 중 (n/10)" 를 표시한다.
    const result = await fetchProducts(keyword, {
      signal,
      onAttempt: (n) =>
        store.getState().forEach((p) =>
          update({
            ...p,
            status: "LOADING",
            retryAttempt: n,
            data: undefined,
          }),
        ),
    });

    products.forEach((product) => {
      const matched = result.find(
        (r) =>
          String(r.productId) === String(product.productId) &&
          String(r.itemId) === String(product.itemId),
      );

      if (!matched) {
        update({ ...product, status: "FAIL", retryAttempt: undefined });
        return;
      }

      update(completeState(product, matched));
    });

    if (!runs.isCurrent(generation)) return;

    const noDataStates = store
      .getState()
      .filter((item) => item.status === "FAIL" || item.status === undefined);

    // 큐가 하나씩 보내므로 실제 네트워크 동시성은 늘지 않는다.
    await Promise.allSettled(
      noDataStates.map(async (product) => {
        try {
          const key = productKey(product);
          if (!key) {
            update({ ...product, status: "FAIL", retryAttempt: undefined });
            return;
          }

          update({
            ...product,
            status: "LOADING",
            retryAttempt: undefined,
            data: undefined,
          });

          const response = await fetchSingleProduct(key, {
            signal,
            onAttempt: (n) =>
              update({
                ...product,
                status: "LOADING",
                retryAttempt: n,
                data: undefined,
              }),
          });

          update(completeState(product, response));
        } catch (err: any) {
          // 개별 요청은 카드 N 개 토스트를 막기 위해 토스트 없이 카드만 바꾼다.
          const failure = toCardFailure(err);
          if (failure === "LOGIN" && runs.isCurrent(generation)) showLoginToast();
          update({
            ...product,
            status: failure === "EMPTY" ? "EMPTY" : "FAIL",
            retryAttempt: undefined,
          });
        }
      }),
    );
  } catch (error: any) {
    if (!runs.isCurrent(generation)) return;
    console.error("[handleViewProductMetrics] Caught error:", error);

    const failure = toCardFailure(error);
    if (failure === "LOGIN" || error?.code === "NO_KEYWORD") {
      document.querySelectorAll(".ct-metrics").forEach((el) => el.remove());
      store.reset();
      if (failure === "LOGIN") {
        showLoginToast();
      } else {
        await renderErrorToast(ctx, error.message ?? error.error, error.code);
      }
      return;
    }

    // 어느 분기든 카드를 LOADING 으로 남기지 않는다. 목록을 못 읽어 이번 실행 카드가
    // 없으면, 스토어에 남은 이전 실행(취소됨·늦은 정산은 무시됨) 카드도 여기서 끝낸다.
    store
      .getState()
      .filter((product) => product.status === "LOADING")
      .forEach((product) =>
        store.updateProduct({ ...product, status: "FAIL", retryAttempt: undefined }),
      );
    if (failure === "FAIL_SILENT") return;

    await renderErrorToast(ctx, error?.message ?? error?.error, error?.code);
  }
}

/**
 * 카드 재시도 핸들러 생성. 클릭 시점의 현재 실행 signal 로 요청한다.
 * @param store - 상품 스토어
 * @param renderErrorToast - 에러 토스트 렌더링 함수
 * @param ctx - 컨텍스트
 * @param runs - 지표보기 실행 단위
 * @returns 재시도 이벤트 핸들러
 */
export function createRetryHandler(
  store: ProductStore,
  renderErrorToast: RenderErrorToast,
  ctx: any,
  runs: ListRunController,
) {
  return async (event: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
    const dataId = event.currentTarget.getAttribute("data-dataid");
    if (!dataId) return;

    const run = runs.current();
    if (!run) return;

    const product = store.findProduct(dataId);
    if (!product) return;

    const key = productKey(product);
    if (!key) return;

    const update = (next: ProductState) => {
      if (runs.isCurrent(run.generation)) store.updateProduct(next);
    };

    try {
      update({
        ...product,
        status: "LOADING",
        retryAttempt: undefined,
        data: undefined,
      });

      const retryResponse = await fetchSingleProduct(key, {
        signal: run.signal,
        onAttempt: (n) =>
          update({
            ...product,
            status: "LOADING",
            retryAttempt: n,
            data: undefined,
          }),
      });

      update(completeState(product, retryResponse));
    } catch (error: any) {
      if (!runs.isCurrent(run.generation)) return;

      const failure = toCardFailure(error);
      if (failure === "LOGIN") {
        showLoginToast();
        update({ ...product, status: "FAIL", retryAttempt: undefined });
        return;
      }

      if (failure === "EMPTY") {
        update({ ...product, status: "EMPTY", retryAttempt: undefined });
        return;
      }

      update({ ...product, status: "FAIL", retryAttempt: undefined });
      if (failure === "FAIL_TOAST") {
        await renderErrorToast(ctx, error?.message ?? error?.error, error?.code);
      }
    }
  };
}
