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

    const result = await fetchProducts(keyword);

    products.forEach((product) => {
      const matched = result.find(
        (r) =>
          String(r.productId) === String(product.productId) &&
          String(r.itemId) === String(product.itemId),
      );

      if (!matched) {
        store.updateProduct({ ...product, status: "FAIL" });
        return;
      }

      store.updateProduct({
        ...product,
        status: "COMPLETE",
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
      store.updateProduct({ ...product, status: "LOADING", data: undefined });

      try {
        const response = await fetchSingleProduct(product.itemId!);

        store.updateProduct({
          ...product,
          status: "COMPLETE",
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
          store.updateProduct({ ...product, status: "FAIL" });
          return;
        }

        if (err.code === "EMPTY") {
          store.updateProduct({ ...product, status: "EMPTY" });
        } else {
          store.updateProduct({ ...product, status: "FAIL" });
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
      store.updateProduct({ ...product, status: "LOADING", data: undefined });

      const retryResponse = await fetchSingleProduct(product.itemId!);

      store.updateProduct({
        ...product,
        status: "COMPLETE",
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
        store.updateProduct({ ...product, status: "FAIL" });
        return;
      }

      if (error.code === "EMPTY") {
        store.updateProduct({ ...product, status: "EMPTY" });
      } else {
        store.updateProduct({ ...product, status: "FAIL" });
        if (!isLoginRequiredError(error)) {
          await renderErrorToast(ctx, error.message ?? error.error, error.code);
        }
      }
    }
  };
}
