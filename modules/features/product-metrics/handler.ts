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
import {
  isLoginRequiredError,
  showLoginToast,
} from "@/modules/features/login/login-handler";
import { retryOnRateLimit } from "@/modules/core/rate-limit-retry";

/**
 * 상품 지표 보기 핸들러
 * @param store - 상품 스토어
 * @param renderErrorToast - 에러 토스트 렌더링 함수
 * @param ctx - 컨텍스트
 */
export async function handleViewProductMetrics(
  store: ProductStore,
  renderErrorToast: (ctx: any, message: string, code?: string) => Promise<void>,
  ctx: any,
) {
  try {
    initMetricsStyle();

    const productListElement = getProductListElement();
    const liElements = productListElement?.getElementsByTagName("li");
    const products = liElementsToProducts(liElements);

    store.setProducts(products);

    products.forEach((product) => {
      renderProductBox(
        product,
        createRetryHandler(store, renderErrorToast, ctx),
      );
    });

    const keyword = getSearchKeywordFromUrl();
    if (!keyword) {
      throw {
        code: "NO_KEYWORD",
        message: "URL에 검색 키워드가 없습니다.",
      };
    }

    // 리스트 배치 검색(pre-matching/search)이 429 면 helper 가 10초 간격 최대 10회
    // 재시도한다. 재시도 대기 중에는 로딩 카드에 "재시도 중 (n/10)" 를 표시한다.
    const result = await retryOnRateLimit(() => fetchProducts(keyword), {
      onAttempt: (n) =>
        store.getState().forEach((p) =>
          store.updateProduct({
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
        store.updateProduct({ ...product, status: "FAIL", retryAttempt: undefined });
        return;
      }

      store.updateProduct({
        ...product,
        status: "COMPLETE",
        retryAttempt: undefined,
        data: {
          brandName: matched.brandName,
          pv: matched.pvLast28Day,
          sales: matched.salesLast28d,
          totalSales: calculateTotalSales(
            matched.salesLast28d,
            product.listCardPrice,
          ),
          rate: calculateRate(matched.pvLast28Day, matched.salesLast28d),
        },
      });
    });

    const noDataStates = store
      .getState()
      .filter((item) => item.status === "FAIL" || item.status === undefined);

    noDataStates.forEach(async (product) => {
      store.updateProduct({
        ...product,
        status: "LOADING",
        retryAttempt: undefined,
        data: undefined,
      });

      try {
        const response = await retryOnRateLimit(
          () => fetchSingleProduct(product.itemId!),
          {
            onAttempt: (n) =>
              store.updateProduct({
                ...product,
                status: "LOADING",
                retryAttempt: n,
                data: undefined,
              }),
          },
        );

        store.updateProduct({
          ...product,
          status: "COMPLETE",
          retryAttempt: undefined,
          data: {
            brandName: response.brandName,
            pv: response.pvLast28Day,
            sales: response.salesLast28d,
            totalSales: calculateTotalSales(
              response.salesLast28d,
              product.listCardPrice,
            ),
            rate: calculateRate(response.pvLast28Day, response.salesLast28d),
          },
        });
      } catch (err: any) {
        if (isLoginRequiredError(err)) {
          showLoginToast();
          store.updateProduct({ ...product, status: "FAIL", retryAttempt: undefined });
          return;
        }

        if (err.code === "EMPTY") {
          store.updateProduct({ ...product, status: "EMPTY", retryAttempt: undefined });
        } else {
          store.updateProduct({ ...product, status: "FAIL", retryAttempt: undefined });
        }
      }
    });
  } catch (error: any) {
    console.error("[handleViewProductMetrics] Caught error:", error);
    document.querySelectorAll(".ct-metrics").forEach((el) => el.remove());

    if (isLoginRequiredError(error)) {
      showLoginToast();
      return;
    }

    await renderErrorToast(ctx, error.message ?? error.error, error.code);
  }
}

/**
 * 재시도 핸들러 생성
 * @param store - 상품 스토어
 * @param renderErrorToast - 에러 토스트 렌더링 함수
 * @param ctx - 컨텍스트
 * @returns 재시도 이벤트 핸들러
 */
function createRetryHandler(
  store: ProductStore,
  renderErrorToast: (ctx: any, message: string, code?: string) => Promise<void>,
  ctx: any,
) {
  return async (event: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
    const dataId = event.currentTarget.getAttribute("data-dataid");
    if (!dataId) return;

    const product = store.findProduct(dataId);
    if (!product) return;

    try {
      store.updateProduct({
        ...product,
        status: "LOADING",
        retryAttempt: undefined,
        data: undefined,
      });

      const retryResponse = await retryOnRateLimit(
        () => fetchSingleProduct(product.itemId!),
        {
          onAttempt: (n) =>
            store.updateProduct({
              ...product,
              status: "LOADING",
              retryAttempt: n,
              data: undefined,
            }),
        },
      );

      store.updateProduct({
        ...product,
        status: "COMPLETE",
        retryAttempt: undefined,
        data: {
          brandName: retryResponse.brandName,
          pv: retryResponse.pvLast28Day,
          sales: retryResponse.salesLast28d,
          totalSales: calculateTotalSales(
            retryResponse.salesLast28d,
            product.listCardPrice,
          ),
          rate: calculateRate(
            retryResponse.pvLast28Day,
            retryResponse.salesLast28d,
          ),
        },
      });
    } catch (error: any) {
      if (isLoginRequiredError(error)) {
        showLoginToast();
        store.updateProduct({ ...product, status: "FAIL", retryAttempt: undefined });
        return;
      }

      if (error.code === "EMPTY") {
        store.updateProduct({ ...product, status: "EMPTY", retryAttempt: undefined });
      } else {
        store.updateProduct({ ...product, status: "FAIL", retryAttempt: undefined });
        if (!isLoginRequiredError(error)) {
          await renderErrorToast(ctx, error.message ?? error.error, error.code);
        }
      }
    }
  };
}
