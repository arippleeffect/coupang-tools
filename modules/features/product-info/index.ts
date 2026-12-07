import {
  waitForElement,
  debounce,
  getIdFromLocation,
  getIdFromLocationAsync,
  getVendorItemIdFromUrl,
  getProductIdFromPath,
} from "@/modules/core/dom";
import { fetchSingleProduct, calculateRate } from "@/modules/api/client";
import { formatCurrencyKRW } from "@/modules/ui/metrics";
import {
  injectProductInfoAfterHeader,
  injectLoadingProductInfo,
  injectLicenseCheckingInfo,
  injectFailProductInfo,
  injectEmptyProductInfo,
  injectLoginRequiredProductInfo,
} from "./injector";
import { ensureHelloStyle } from "./styles";
import { SELECTORS } from "@/modules/constants/selectors";
import { isLoginRequiredError } from "@/modules/features/login/login-handler";
import { showErrorToast } from "./toast-error";
import { SEARCH_RESTRICTED_TITLE } from "@/modules/core/wing-queue-types";
import { validateLicenseOnAction } from "@/modules/core/license-validator";
import { validateOptionPrices } from "@/modules/features/price-validation";
import { getInPageOptionPrices } from "@/modules/features/option-price/in-page-source";
import {
  decideDetailRevenue,
  decideDetailRevenueWithSources,
} from "@/modules/features/option-price/parser";
import { RequestTokenController } from "./request-token";

// soft-nav(hashchange/popstate/MutationObserver/reMount)로 상품이 바뀌면
// 이전 in-flight 요청의 응답이 현재 화면에 주입되지 않도록 하는 모듈 스코프 가드.
const requestToken = new RequestTokenController();

// 현재 상세 요청의 취소 컨트롤러. 목록 지표보기 실행과는 따로 둔다.
let detailController: AbortController | null = null;

/**
 * 이전 상세 요청을 스테일 처리한다. abort 가 true 면(상품이 바뀜·새 요청이 시작되지 않는
 * 조기 종료) 그 요청을 큐에서도 뺀다. 같은 상품이면 abort:false 로 두어, 이어지는
 * fetchAndInjectProductInfo 가 같은 큐 항목(대기 위치·재시도 횟수)을 이어받게 한다.
 */
export function invalidateDetailRequest({ abort }: { abort: boolean }) {
  requestToken.invalidate();
  if (abort) {
    detailController?.abort();
    detailController = null;
  }
}

// 상세 페이지 이동 알림 처리기. setupLazyProductInfo 가 리스너를 붙일 때 등록한다.
let onDetailNavigation: (() => void) | null = null;

/**
 * background 의 history 상태 변경 알림을 상세 쪽에 전한다. 상세 컨테이너가 교체·분리돼
 * MutationObserver 가 울리지 않아도 이전 상품 요청을 큐에서 빼기 위한 것이다.
 */
export function notifyDetailNavigation() {
  onDetailNavigation?.();
}

async function injectLicenseRequiredBanner() {
  const root = document.querySelector(SELECTORS.PRODUCT_DETAIL_CONTAINER);
  if (!root) return;

  const existing = root.querySelector(SELECTORS.CT_PRODINFO);
  if (existing) existing.remove();

  const banner = document.createElement("div");
  banner.className = "ct-prodinfo";
  banner.style.cssText = `
    background: #fef2f2;
    border: 2px solid #fca5a5;
    border-radius: 12px;
    padding: 20px;
    margin: 16px 0;
    text-align: center;
  `;

  banner.innerHTML = `
    <div style="font-size: 48px; margin-bottom: 12px;">🔐</div>
    <h3 style="font-size: 18px; font-weight: 700; color: #991b1b; margin-bottom: 8px;">
      라이선스 활성화 필요
    </h3>
    <p style="font-size: 14px; color: #991b1b; margin-bottom: 16px;">
      이 기능을 사용하려면 라이선스를 활성화해야 합니다.
    </p>
    <button class="license-activate-btn" style="
      background: #10b981;
      color: white;
      border: none;
      padding: 12px 24px;
      border-radius: 8px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s;
    ">
      라이선스 활성화
    </button>
  `;

  const btn = banner.querySelector(
    ".license-activate-btn",
  ) as HTMLButtonElement;
  btn.onmouseover = () => {
    btn.style.background = "#059669";
  };
  btn.onmouseout = () => {
    btn.style.background = "#10b981";
  };
  btn.onclick = () => {
    const licensePageUrl = browser.runtime.getURL("/license.html");
    window.open(licensePageUrl, "_blank");
  };

  const anchor = root.querySelector("");
  if (anchor?.parentElement) {
    anchor.parentElement.insertBefore(banner, anchor.nextSibling);
  }
}

export async function fetchAndInjectProductInfo(pid: string) {
  const token = requestToken.next();
  const controller = new AbortController();
  const previous = detailController;
  detailController = controller;
  try {
    // 요청 과다 대기·재시도는 큐가 한다. 대기 중에는 상세 로딩 배너에 "재시도 중 (n/10)" 를
    // 표시하되, soft-nav 로 다른 상품 요청이 시작됐으면(스테일) 로딩 갱신을 건너뛴다.
    // 새 요청을 먼저 큐에 붙인 뒤 이전 요청을 취소한다 — 같은 상품이면 기존 큐 항목을 이어받는다.
    const request = fetchSingleProduct(pid, {
      signal: controller.signal,
      onAttempt: (n) => {
        if (!requestToken.isLatest(token)) return;
        injectLoadingProductInfo(n);
      },
    });
    previous?.abort();
    const matched = await request;

    // fetch 대기 중 soft-nav 로 다른 상품 요청이 시작됐으면 이 응답은 스테일 →
    // 현재 화면(다른 상품)에 주입 금지. (스테일 A 응답을 B 화면에 주입하면
    // B 가격 × A 판매량 = 재무 수치 오표시)
    if (!requestToken.isLatest(token)) return;

    const rateText = calculateRate(matched.pvLast28Day, matched.salesLast28d);

    // 상세 매출을 __next_f couponPrice 기반으로 1차 렌더 전에 동기 결정
    // (options 0개 / soft-nav pid 불일치 / couponPrice 상이 → 숨김 → '-')
    // 옵션 스코핑 기준을 이 요청의 상품(matched.productId)으로 고정해
    // salesLast28d(matched) 와 옵션 가격을 동일 상품으로 맞춘다.
    // (pid 는 itemId 일 수 있어 addToCartUrl productId 스코핑과 형식이 어긋남)
    const currentPid = String(matched.productId);
    const options = getInPageOptionPrices(currentPid);
    const decision = decideDetailRevenue(options, matched.salesLast28d, false);
    const revenueHidden = decision.hidden;
    const totalSalesValue = revenueHidden
      ? undefined
      : formatCurrencyKRW(decision.revenue);

    // 먼저 기본 지표 렌더링
    injectProductInfoAfterHeader({
      productId: String(pid),
      itemId: matched.itemId,
      brandName: matched?.brandName,
      pvLast28Day: matched?.pvLast28Day,
      salesLast28d: matched?.salesLast28d,
      rateText,
      revenueHidden,
      revenueHiddenReason: decision.reason,
      totalSales: totalSalesValue,
    });

    // 비동기로 가격 검증 수행 (실패해도 기존 지표 유지)
    const productId = getProductIdFromPath();
    const vendorItemId = getVendorItemIdFromUrl();
    if (productId && vendorItemId && typeof matched.salePrice === "number") {
      validateOptionPrices(productId, vendorItemId, matched.salePrice).then(
        (priceValidation) => {
          // 검증 대기 중 soft-nav 로 다른 상품 요청이 시작됐으면 스테일 → 재렌더 금지
          if (!requestToken.isLatest(token)) return;
          // 1차 in-page __next_f 옵션이 있으면 그걸로(couponPrice) 계산하고,
          // 없으면(soft-nav 등) network quantity-info 옵션가로 폴백 계산한다.
          const finalDecision = decideDetailRevenueWithSources(
            options,
            priceValidation?.options ?? null,
            matched.salesLast28d,
          );
          injectProductInfoAfterHeader({
            productId: String(pid),
            itemId: matched.itemId,
            brandName: matched?.brandName,
            pvLast28Day: matched?.pvLast28Day,
            salesLast28d: matched?.salesLast28d,
            rateText,
            revenueHidden: finalDecision.hidden,
            revenueHiddenReason: finalDecision.reason,
            priceValidation: priceValidation ?? undefined,
            totalSales: finalDecision.hidden
              ? undefined
              : formatCurrencyKRW(finalDecision.revenue),
          });
        },
      );
    }
  } catch (e: any) {
    // 스테일 요청의 에러 UI(실패/로그인/토스트)가 현재 상품 화면을 덮지 않도록 가드
    if (!requestToken.isLatest(token)) return;

    if (isLoginRequiredError(e)) {
      injectLoginRequiredProductInfo();
      return;
    }

    if (e.code === "EMPTY") {
      injectEmptyProductInfo();
      return;
    }

    injectFailProductInfo(pid);
    setupRetryHandler(pid);
    // 중지·연결 끊김은 토스트 없이 실패 배너와 재시도 버튼만 보여 준다.
    if (e.code === "CANCELLED" || e.code === "QUEUE_DISCONNECTED") return;
    if (e.code === "SEARCH_RESTRICTED") {
      showErrorToast(e.message, SEARCH_RESTRICTED_TITLE);
      return;
    }
    showErrorToast(
      e.message || e.error || "상품 정보를 불러오는 중 오류가 발생했습니다",
    );
  }
}

/**
 * 초기화 async gap(waitForElement + validateLicenseOnAction) 동안 리스너가 아직
 * 등록되지 않은 구간에서 soft-nav 로 URL 이 바뀌었을 수 있으므로, 주입/요청 직전
 * 재확인한 currentId 를 기준으로 진행할 상품 id 를 결정하는 순수 헬퍼.
 * - currentId 가 없으면(상품 페이지 이탈) null 을 반환해 진행을 중단한다.
 * - currentId 가 있으면 캡처했던 capturedId 와 같든 다르든 항상 최신 currentId 를 쓴다.
 *   → gap 동안 A→B 로 바뀌었으면 옛 A 가 아니라 최신 B 로 fetch 해 A 매출이 B 화면에
 *     노출되는 것을 막는다.
 */
export function resolveInitialProductId(
  capturedId: string | null,
  currentId: string | null,
): string | null {
  void capturedId;
  if (!currentId) return null;
  return currentId;
}

/**
 * 쿠팡(Next.js) 정방향 상품 이동은 history.pushState 라 hashchange/popstate 가 뜨지
 * 않고 MutationObserver 만 발화한다. 이 콜백에서 ensure() 의 150ms 디바운스 밖으로
 * 동기 감지해 이전 in-flight 요청을 즉시 무효화할지 판정하는 순수 헬퍼.
 * - syncId(현재 URL 상품 id)가 마지막 렌더한 상품과 다르면 무효화 대상(true).
 * - id 를 못 읽거나 그대로면 무효화하지 않는다(false).
 * 이렇게 하면 디바운스 창 동안 이전 상품 응답이 isLatest 가드를 통과해 주입되는
 * 레이스를 막는다.
 */
export function shouldInvalidateOnMutation(
  syncId: string | null,
  lastRenderedPid: string | null,
): boolean {
  return !!syncId && syncId !== lastRenderedPid;
}

/**
 * Setup lazy product info injection
 */
export function setupLazyProductInfo() {
  const exec = async () => {
    const id = getIdFromLocation();
    if (!id) return;

    try {
      await waitForElement(SELECTORS.PRODUCT_DETAIL_CONTAINER, 12000);
    } catch {}

    ensureHelloStyle();

    // Show license checking loading first
    injectLicenseCheckingInfo();

    // Check license (매 요청마다 서버 체크)
    const licenseResult = await validateLicenseOnAction();
    if (!licenseResult.valid) {
      await injectLicenseRequiredBanner();
      return;
    }

    // waitForElement + validateLicenseOnAction await 동안엔 MutationObserver/
    // hashchange/popstate 리스너가 아직 미등록이다(아래에서 등록). 이 gap 동안
    // soft-nav(A→B)가 일어나면 캡처했던 id(A)로 fetch 해 A 매출이 B 화면에 노출된다.
    // 주입/요청 직전 현재 URL 을 재확인해 최신 상품(activeId) 기준으로만 진행한다.
    const activeId = resolveInitialProductId(id, getIdFromLocation());
    if (!activeId) return;

    // License valid - show product loading
    injectLoadingProductInfo();
    // 현재 배너/요청이 어느 상품(activeId)에 대한 것인지 추적한다.
    // soft-nav 로 상품이 바뀌면(curId !== lastRenderedPid) stale 배너가 남아 있어도
    // 새 요청을 트리거하기 위한 기준값.
    let lastRenderedPid: string | null = activeId;
    // 탐색 세대. ensure()/reMount() 체인이 시작될 때 올리고, 각 await 뒤 바뀌었으면
    // 더 새 탐색이 화면을 책임지므로 이 체인은 아무것도 하지 않고 끝낸다.
    // (늦게 끝난 이전 체인이 새 요청을 abort 하고 이전 상품 지표를 띄우는 것을 막는다)
    let navGeneration = 0;
    fetchAndInjectProductInfo(activeId);

    const root = document.querySelector(SELECTORS.PRODUCT_DETAIL_CONTAINER);
    if (!root) return;

    const ensure = debounce(async () => {
      const banner = root.querySelector(SELECTORS.CT_PRODINFO);
      // 동기 URL id 로 상품 변경을 먼저 감지한다(getIdFromLocationAsync 대기 gap 전에).
      const syncId = getIdFromLocation();
      const productChanged = !!syncId && syncId !== lastRenderedPid;
      // 재요청 조건: 배너가 없거나(초기/쿠팡 재렌더로 제거됨) 상품이 바뀌었을 때(soft-nav).
      // 배너가 있고 상품도 그대로면(정상 상태) 재요청하지 않아 MutationObserver 루프를 막는다.
      // stale A 배너가 남아 있어도 상품이 B 로 바뀌면 B fetch 를 막지 않는다.
      if (banner && !productChanged) {
        // 상품 id 가 없는 화면으로 SPA 이동했으면 이전 상품 요청을 큐에서 뺀다.
        // lastRenderedPid 를 비워 MutationObserver 가 반복 호출해도 한 번만 처리한다.
        if (!syncId && lastRenderedPid) {
          navGeneration += 1;
          lastRenderedPid = null;
          invalidateDetailRequest({ abort: true });
        }
        return;
      }
      const gen = ++navGeneration;
      // 재요청 확정 → license 체인/getIdFromLocationAsync 등 async 작업 전에 즉시
      // 이전 in-flight 요청을 스테일 처리한다. 그래야 async gap 동안 도착하는 이전
      // 상품 응답이 isLatest 가드에서 걸러진다. 상품이 바뀌었으면 큐에서도 바로 뺀다.
      invalidateDetailRequest({ abort: productChanged });
      const curId = await getIdFromLocationAsync();
      if (gen !== navGeneration) return;
      if (!curId) {
        invalidateDetailRequest({ abort: true });
        return;
      }
      lastRenderedPid = curId;
      injectLicenseCheckingInfo();
      const licenseResult = await validateLicenseOnAction();
      if (gen !== navGeneration) return;
      if (!licenseResult.valid) {
        invalidateDetailRequest({ abort: true });
        await injectLicenseRequiredBanner();
        return;
      }
      injectLoadingProductInfo();
      fetchAndInjectProductInfo(curId);
    }, 150);

    const mo = new MutationObserver(() => {
      // pushState soft-nav 는 hashchange/popstate 없이 여기만 발화한다. ensure() 의
      // 150ms 디바운스 밖에서 상품 변경을 동기 감지하면 즉시 이전 in-flight 요청을
      // 무효화해, 그 창 동안 도착하는 이전 상품 응답의 isLatest 통과를 막는다.
      // 탐색 세대도 바로 올려, 라이선스 확인 중이던 이전 체인이 디바운스 창 안에
      // 끝나도 요청을 되살리지 못하게 한다(같은 상품의 반복 호출은 세대를 건드리지 않는다).
      if (shouldInvalidateOnMutation(getIdFromLocation(), lastRenderedPid)) {
        navGeneration += 1;
        invalidateDetailRequest({ abort: true });
      }
      ensure();
    });
    mo.observe(root, { childList: true, subtree: true });

    const reMount = () => {
      // hashchange/popstate 는 확정된 soft-nav 이벤트 → 즉시(동기) 이전 in-flight
      // 요청을 스테일 처리한다. setTimeout(60ms)/getIdFromLocationAsync/license 체인
      // gap 동안 도착하는 이전 상품 응답이 isLatest 가드에서 걸러지도록 최대한 이르게 무효화.
      // 같은 상품에서도 올 수 있으므로 상품이 바뀌었을 때만 큐에서 바로 뺀다.
      invalidateDetailRequest({
        abort: shouldInvalidateOnMutation(getIdFromLocation(), lastRenderedPid),
      });
      const gen = ++navGeneration;
      setTimeout(async () => {
        if (gen !== navGeneration) return;
        const nid = await getIdFromLocationAsync();
        if (gen !== navGeneration) return;
        if (nid) {
          lastRenderedPid = nid;
          injectLicenseCheckingInfo();
          const licenseResult = await validateLicenseOnAction();
          if (gen !== navGeneration) return;
          if (!licenseResult.valid) {
            invalidateDetailRequest({ abort: true });
            await injectLicenseRequiredBanner();
            return;
          }
          injectLoadingProductInfo();
          fetchAndInjectProductInfo(nid);
        } else {
          invalidateDetailRequest({ abort: true });
        }
      }, 60);
    };

    window.addEventListener("hashchange", reMount);
    window.addEventListener("popstate", reMount);

    // history 상태 변경 알림: URL 상품이 마지막 상품과 다르면(없어진 경우 포함) 이전
    // 요청을 큐에서 뺀다. 상품 id 가 없어지면 ensure() 와 같이 lastRenderedPid 를 비우고,
    // 다른 상품이면 그대로 두어 ensure 가 상품 변경으로 보고 새로 요청하게 한다.
    // 세대를 올리면 준비 중이던 체인(ensure·reMount)이 빠지므로, MO 경로처럼 ensure 를
    // 다시 걸어 새 상품 요청을 책임진다. ensure 는 분리된 root 에서도 querySelector 만 하고
    // 배너·요청은 문서의 현재 상세 컨테이너 기준이라 root 가 분리돼도 무해하다.
    onDetailNavigation = () => {
      const syncId = getIdFromLocation();
      if (syncId === lastRenderedPid) return;
      navGeneration += 1;
      if (!syncId) lastRenderedPid = null;
      invalidateDetailRequest({ abort: true });
      if (syncId) ensure();
    };
  };

  if (
    document.readyState === "complete" ||
    document.readyState === "interactive"
  ) {
    (window as any).requestIdleCallback
      ? (window as any).requestIdleCallback(exec, { timeout: 1200 })
      : setTimeout(exec, 0);
  } else {
    window.addEventListener(
      "DOMContentLoaded",
      () => {
        (window as any).requestIdleCallback
          ? (window as any).requestIdleCallback(exec, { timeout: 1200 })
          : setTimeout(exec, 0);
      },
      { once: true },
    );
  }
}

export function setupRetryHandler(pid: string) {
  const root = document.querySelector(SELECTORS.PRODUCT_DETAIL_CONTAINER);
  if (!root) return;

  const btn = root.querySelector(".retry-btn") as HTMLButtonElement | null;
  if (btn) {
    btn.onclick = () => {
      injectLoadingProductInfo();
      fetchAndInjectProductInfo(pid);
    };
  }
}
