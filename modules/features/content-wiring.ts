import { MESSAGE_TYPE, type ProductState } from "@/types";
import { WING_MESSAGES } from "@/modules/core/wing-queue-types";
import type { ContentScriptContext } from "#imports";
import type { ProductStore } from "@/modules/core/state";
import type { WingQueueClient } from "@/modules/api/wing-queue-client";
import type { MountQueueStatusOptions } from "@/modules/features/queue-status";
import { showLoginToast } from "@/modules/features/login/login-handler";
import { handleVendorReturnExport } from "@/modules/features/excel-export";
import { createRetryHandler } from "./product-metrics/handler";
import { resetMetricsPage } from "./product-metrics/reset";
import { notifyDetailNavigation } from "./product-info";
import type { ListRunController } from "./product-metrics/list-run";

type RenderErrorToast = (ctx: any, message: string, code?: string) => Promise<void>;

type WireMetricsContentDeps = {
  ctx: ContentScriptContext;
  store: ProductStore;
  runs: ListRunController;
  client: WingQueueClient;
  renderProductBox: (
    product: ProductState,
    onRetry: ReturnType<typeof createRetryHandler>,
  ) => void;
  updateBanner: (ctx: ContentScriptContext, state: ProductState[]) => void;
  resetBanner: () => void;
  mountQueueStatus: (opts: MountQueueStatusOptions) => () => void;
  handleViewProductMetrics: (
    store: ProductStore,
    renderErrorToast: RenderErrorToast,
    ctx: any,
    runs: ListRunController,
  ) => Promise<void>;
  renderErrorToast: RenderErrorToast;
  /** 상세 화면에 페이지 이동을 알린다. 기본은 product-info 의 알림 함수 */
  notifyDetailNavigation?: () => void;
};

/**
 * 목록 페이지 지표보기 content 배선: 카드 렌더 구독·대기 안내 상자·메시지 처리.
 * @returns runtime 메시지 처리 함수
 */
export function wireMetricsContent(deps: WireMetricsContentDeps) {
  const { ctx, store, runs, client, renderErrorToast } = deps;

  store.subscribe((state) => {
    state.forEach((product) => {
      deps.renderProductBox(
        product,
        createRetryHandler(store, renderErrorToast, ctx, runs),
      );
    });
    deps.updateBanner(ctx, state);
  });

  deps.mountQueueStatus({ ctx, client });

  async function onMessage(msg: any) {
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

    // 오른쪽 클릭 지표보기 전에 background 가 제한을 확인했다 — 카드를 그리지 않고 안내만 띄운다.
    if (msg.type === MESSAGE_TYPE.SEARCH_RESTRICTED) {
      renderErrorToast(ctx, WING_MESSAGES.SEARCH_RESTRICTED, "SEARCH_RESTRICTED");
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
      resetMetricsPage(store, runs, deps.resetBanner);
      (deps.notifyDetailNavigation ?? notifyDetailNavigation)();
    }

    if (msg.type === MESSAGE_TYPE.VIEW_PRODUCT_METRICS) {
      await deps.handleViewProductMetrics(store, renderErrorToast, ctx, runs);
    }
  }

  return { onMessage };
}
