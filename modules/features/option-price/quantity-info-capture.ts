import type { QuantityInfoResponse } from "@/types";

/**
 * MAIN world 에서 캡처한 quantity-info 응답을 격리 월드(content script)로
 * 전달하는 postMessage 의 출처 마커.
 */
export const QTY_INFO_CAPTURE_SOURCE = "ct-qty-info-capture";

const cache = new Map<string, QuantityInfoResponse>();
const waiters = new Map<string, Set<(value: QuantityInfoResponse) => void>>();
let installed = false;

function cacheKey(productId: string, vendorItemId: string): string {
  return `${productId}:${vendorItemId}`;
}

/**
 * quantity-info 요청 URL 인지 판정하고 productId·vendorItemId 를 추출한다.
 * @param url - 상대/절대 URL 문자열
 * @returns 매칭 시 id 쌍, 아니면 null
 */
export function matchQuantityInfoUrl(
  url: string,
): { productId: string; vendorItemId: string } | null {
  try {
    const parsed = new URL(url, "https://www.coupang.com");
    if (!parsed.pathname.includes("next-api/products/quantity-info")) {
      return null;
    }
    const productId = parsed.searchParams.get("productId");
    const vendorItemId = parsed.searchParams.get("vendorItemId");
    if (!productId || !vendorItemId) return null;
    return { productId, vendorItemId };
  } catch {
    return null;
  }
}

/**
 * MAIN world 캡처 메시지를 수신해 캐시에 저장하고 대기자를 깨우는 리스너를 설치한다.
 * 중복 호출 시 리스너를 한 번만 등록한다(idempotent).
 */
export function installQuantityInfoCapture(): void {
  if (installed) return;
  installed = true;
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.source !== QTY_INFO_CAPTURE_SOURCE) return;

    const { productId, vendorItemId, payload } = data;
    if (typeof productId !== "string" || typeof vendorItemId !== "string") {
      return;
    }

    const key = cacheKey(productId, vendorItemId);
    const response = payload as QuantityInfoResponse;
    cache.set(key, response);

    const pending = waiters.get(key);
    if (pending) {
      waiters.delete(key);
      pending.forEach((resolve) => resolve(response));
    }
  });
}

/**
 * 이미 캡처된 quantity-info 응답을 동기 조회한다.
 * @returns 캐시된 응답 또는 null
 */
export function getCapturedQuantityInfo(
  productId: string,
  vendorItemId: string,
): QuantityInfoResponse | null {
  return cache.get(cacheKey(productId, vendorItemId)) ?? null;
}

/**
 * quantity-info 캡처를 대기한다. 이미 캐시가 있으면 즉시 resolve 하고,
 * 없으면 매칭 캡처 도착까지 대기하다가 timeout 시 null 로 resolve 한다.
 * @param timeoutMs - 대기 제한(기본 2500ms)
 */
export function waitForQuantityInfo(
  productId: string,
  vendorItemId: string,
  timeoutMs = 2500,
): Promise<QuantityInfoResponse | null> {
  const key = cacheKey(productId, vendorItemId);
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;

    const wrapped = (value: QuantityInfoResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const list = waiters.get(key);
      if (list) {
        list.delete(wrapped);
        if (list.size === 0) waiters.delete(key);
      }
      resolve(null);
    }, timeoutMs);

    let list = waiters.get(key);
    if (!list) {
      list = new Set();
      waiters.set(key, list);
    }
    list.add(wrapped);
  });
}

/**
 * 캐시와 대기자를 초기화한다(테스트 격리 + soft-nav 대비).
 */
export function clearQuantityInfoCache(): void {
  cache.clear();
  waiters.clear();
}
