import type { ProductStore } from "@/modules/core/state";
import { SELECTORS } from "@/modules/constants/selectors";
import type { ListRunController } from "./list-run";

/**
 * 목록 페이지 soft-nav 정리: 지표보기 실행의 남은 요청을 취소하고 카드·지표 상자·배너를 비운다.
 * 상세 페이지 요청은 다른 컨트롤러라 영향받지 않는다.
 */
export function resetMetricsPage(
  store: ProductStore,
  runs: ListRunController,
  resetBanner: () => void,
) {
  runs.abort();
  store.reset();
  document.querySelectorAll(SELECTORS.CT_METRICS).forEach((el) => el.remove());
  resetBanner();
}
