import { MESSAGE_TYPE } from "@/types";
import { ProductStore } from "@/modules/core/state";
import { isCoupangProductUrl } from "@/modules/core/dom";
import { renderErrorToast } from "@/modules/ui/toastRenderer";
import { handleViewProductMetrics } from "@/modules/features/product-metrics";
import { renderProductBox } from "@/modules/features/product-metrics/renderer";
import { setupLazyProductInfo } from "@/modules/features/product-info";
import { handleVendorReturnExport } from "@/modules/features/excel-export";
import { updateBanner, resetBanner } from "@/modules/features/banner";
import { SELECTORS } from "@/modules/constants/selectors";
import { showLoginToast } from "@/modules/features/login/login-handler";
import { installQuantityInfoCapture } from "@/modules/features/option-price/quantity-info-capture";
import { retryOnRateLimit } from "@/modules/core/rate-limit-retry";

export default defineContentScript({
  matches: [
    "https://wing.coupang.com/*",
    "https://shop.coupang.com/*",
    "https://www.coupang.com/*",
  ],
  main(ctx) {
    // MAIN world 인터셉터가 캡처하기 전에 리스너를 준비한다.
    installQuantityInfoCapture();

    if (isCoupangProductUrl(location.href)) {
      setupLazyProductInfo();
    }

    const store = new ProductStore();

    store.subscribe((state) => {
      state.forEach((product) => {
        renderProductBox(product, createRetryHandler(store, ctx));
      });
      updateBanner(ctx, state);
    });
    browser.runtime.onMessage.addListener(async (msg) => {
      // 라이선스 무효 메시지 처리
      if (msg.type === MESSAGE_TYPE.LICENSE_INVALID) {
        if (msg.reason === "SUSPENDED") {
          renderErrorToast(ctx, "라이선스가 일시 중지되었습니다. 고객센터에 문의해주세요.", "LICENSE_SUSPENDED");
        } else if (msg.reason === "DEVICE_MISMATCH") {
          renderErrorToast(ctx, "다른 기기에서 라이선스가 활성화되어 있습니다. 다시 활성화해주세요.", "DEVICE_MISMATCH");
        } else {
          renderErrorToast(ctx, "라이선스 활성화가 필요합니다.", "LICENSE_REQUIRED");
        }
        return;
      }

      if (msg.type === MESSAGE_TYPE.ROCKETGROSS_EXPORT_EXCEL) {
        await handleVendorReturnExport();
        return;
      }

      if (msg.type !== MESSAGE_TYPE.EXCEL_DOWNLOAD_BANNER_INIT && !msg.token) {
        showLoginToast();
        return;
      }

      if (msg.type === MESSAGE_TYPE.EXCEL_DOWNLOAD_BANNER_INIT) {
        store.reset();
        document
          .querySelectorAll(SELECTORS.CT_METRICS)
          .forEach((el) => el.remove());
        resetBanner();
      }

      if (msg.type === MESSAGE_TYPE.VIEW_PRODUCT_METRICS) {
        await handleViewProductMetrics(store, renderErrorToast, ctx);
      }
    });
  },
});

/**
 * Create retry handler for failed products
 */
function createRetryHandler(store: ProductStore, ctx: any) {
  return async (event: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
    const dataId = event.currentTarget.getAttribute("data-dataid");
    if (!dataId) return;

    const product = store.findProduct(dataId);
    if (!product || !product.productId) return;

    try {
      const { fetchSingleProduct, calculateRate, calculateTotalSales } =
        await import("@/modules/api/client");

      store.updateProduct({
        ...product,
        status: "LOADING",
        retryAttempt: undefined,
        data: undefined,
      });

      // 429(RATE_LIMITED) 는 helper 내부에서 10초 간격 최대 10회 재시도한다.
      // 재시도 대기 중에는 카드에 "재시도 중 (n/10)" 로딩을 표시한다.
      const response = await retryOnRateLimit(
        () => fetchSingleProduct(product.productId),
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
    } catch (error: any) {
      if (error.code === "EMPTY") {
        store.updateProduct({ ...product, status: "EMPTY", retryAttempt: undefined });
      } else {
        store.updateProduct({ ...product, status: "FAIL", retryAttempt: undefined });
        renderErrorToast(ctx, error.message ?? error.error, error.code);
      }
    }
  };
}
