import { ProductStore } from "@/modules/core/state";
import { isCoupangProductUrl } from "@/modules/core/dom";
import { renderErrorToast } from "@/modules/ui/toastRenderer";
import { handleViewProductMetrics } from "@/modules/features/product-metrics";
import { renderProductBox } from "@/modules/features/product-metrics/renderer";
import { createListRunController } from "@/modules/features/product-metrics/list-run";
import { setupLazyProductInfo } from "@/modules/features/product-info";
import { updateBanner, resetBanner } from "@/modules/features/banner";
import { installQuantityInfoCapture } from "@/modules/features/option-price/quantity-info-capture";
import { mountQueueStatus } from "@/modules/features/queue-status";
import { wingQueueClient } from "@/modules/api/wing-queue-client";
import { wireMetricsContent } from "@/modules/features/content-wiring";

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

    const { onMessage } = wireMetricsContent({
      ctx,
      store: new ProductStore(),
      runs: createListRunController(),
      client: wingQueueClient,
      renderProductBox,
      updateBanner,
      resetBanner,
      mountQueueStatus,
      handleViewProductMetrics,
      renderErrorToast,
    });
    browser.runtime.onMessage.addListener(onMessage);
  },
});
