import { RESTRICTION_CHECK_TIMEOUT_MS } from "@/modules/core/wing-queue-config";

/**
 * 쿠팡윙 상품 등록 화면 설정 스크립트. 서버가 로그인한 계정에 맞춰
 * `var __PAGE_APP_DATA__ = {...}` 를 돌려주고, 그 안의 isProductSearchApiRestricted 가
 * 「비정상적인 상품 등록 활동 감지 → 7일간 카탈로그 매칭 제한」 여부다.
 * 쿠팡윙 화면은 이 값이 true 면 상품 검색(pre-matching)을 막고 경고 창을 띄운다.
 * 「오늘 다시 보지 않기」는 화면의 localStorage 에만 저장돼 이 값에 영향이 없다.
 */
const APP_DATA_URL =
  "https://wing.coupang.com/tenants/seller-web/vendor-inventory/form/app-data.js";

const RESTRICTED_FLAG = /"isProductSearchApiRestricted"\s*:\s*(true|false)/;

/**
 * RESTRICTED: 제한됨, ALLOWED: 제한 아님,
 * UNKNOWN: 확인 실패(네트워크·로그인 화면·값 없음) — 막지 않고 검색을 진행하는 쪽으로 쓴다.
 */
export type SearchRestriction = "RESTRICTED" | "ALLOWED" | "UNKNOWN";

type WingRestrictionDeps = {
  fetch: typeof fetch;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

// 전역 fetch 는 호출 때 읽는다.
const defaultDeps = (): WingRestrictionDeps => ({
  fetch: (input, init) => fetch(input, init),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

/** 쿠팡윙 계정의 카탈로그 매칭(상품 검색) 제한 여부를 한 번 묻는다. 실패해도 throw 하지 않는다. */
export async function fetchSearchRestriction(
  deps: WingRestrictionDeps = defaultDeps(),
): Promise<SearchRestriction> {
  const ac = new AbortController();
  const timer = deps.setTimer(() => ac.abort(), RESTRICTION_CHECK_TIMEOUT_MS);
  try {
    const res = await deps.fetch(APP_DATA_URL, {
      method: "GET",
      credentials: "include",
      signal: ac.signal,
    });
    const contentType = res.headers.get("content-type") ?? "";
    // 세션이 끝나면 로그인 화면(HTML)이 온다. 로그인 안내는 검색 경로가 맡는다.
    if (!res.ok || contentType.includes("text/html")) {
      await res.body?.cancel().catch(() => {});
      return "UNKNOWN";
    }
    const match = RESTRICTED_FLAG.exec(await res.text());
    if (!match) return "UNKNOWN";
    return match[1] === "true" ? "RESTRICTED" : "ALLOWED";
  } catch {
    return "UNKNOWN";
  } finally {
    deps.clearTimer(timer);
  }
}
