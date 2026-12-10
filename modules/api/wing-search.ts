import { COUPANG_COOKIE_KEY, type PreMatchingSearchResponse } from "@/types";
import { FETCH_TIMEOUT_MS } from "@/modules/core/wing-queue-config";
import {
  timeoutFailure,
  wingFailure,
  WING_MESSAGES,
  type WingOutcome,
} from "@/modules/core/wing-queue-types";

// 쿠팡윙 상품 검색. pre-matching/search(2026-12-02) → search-product-items-v2(2026-12-07)
// → post-matching/search(2026-12-10) 로 바꿨다. 요청 본문·응답 꺼내기는 v2 때 형식을 그대로 쓴다.
const SEARCH_URL =
  "https://wing.coupang.com/tenants/seller-web/post-matching/search";
const WING_ORIGIN = "https://wing.coupang.com";

type WingSearchDeps = {
  fetch: typeof fetch;
  getCookie: (name: string) => Promise<string | undefined | null>;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

// 전역 `browser` 는 호출 때 읽는다(import 시점에 읽으면 vitest 에서 깨진다).
const defaultDeps = (): WingSearchDeps => ({
  fetch: (input, init) => fetch(input, init),
  getCookie: async (name) =>
    (await browser.cookies.get({ name, url: WING_ORIGIN }))?.value,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

/** v2 응답은 결과를 바로 주거나 `{ data: {...} }` 로 한 번 감싸 준다(쿠팡윙 화면도 둘 다 받는다). */
const unwrapSearchResponse = (json: any): PreMatchingSearchResponse =>
  json && typeof json === "object" && json.data && typeof json.data === "object" && "result" in json.data
    ? json.data
    : json;

const errorMessage = (err: unknown) =>
  err && typeof err === "object" && "message" in err
    ? String((err as { message: unknown }).message)
    : String(err);

/**
 * 쿠팡윙 상품 검색(post-matching/search)을 정확히 1번 보내고 결과를 판정만 한다.
 * 재시도·대기는 큐가 정한다. 큐 signal 과 자기 20초 마감 중 먼저 오는 쪽이 끊는다.
 */
export async function executeWingSearch(
  key: string,
  signal: AbortSignal,
  deps: WingSearchDeps = defaultDeps(),
): Promise<WingOutcome> {
  if (signal.aborted) return { kind: "error", failure: timeoutFailure() };

  const ac = new AbortController();
  const onQueueAbort = () => ac.abort();
  signal.addEventListener("abort", onQueueAbort, { once: true });
  const timer = deps.setTimer(() => ac.abort(), FETCH_TIMEOUT_MS);

  const aborted = new Promise<"ABORTED">((resolve) => {
    ac.signal.addEventListener("abort", () => resolve("ABORTED"), {
      once: true,
    });
  });

  const run = async (): Promise<WingOutcome> => {
    let token: string | undefined | null;
    let sessionId: string | undefined | null;
    try {
      token = await deps.getCookie(COUPANG_COOKIE_KEY.XSRF_TOKEN);
      sessionId = await deps.getCookie("sxSessionId");
    } catch (err) {
      return {
        kind: "error",
        failure: wingFailure("PRE_MATCHING_SEARCH_FAILED", errorMessage(err)),
      };
    }
    if (!token || !sessionId) {
      return {
        kind: "error",
        failure: wingFailure("NO_XSRF_TOKEN", WING_MESSAGES.NO_XSRF_TOKEN),
      };
    }
    // 쿠키를 기다리는 사이 마감·큐 abort 가 났으면 요청을 보내지 않는다.
    if (ac.signal.aborted) return { kind: "error", failure: timeoutFailure() };

    let res: Response;
    try {
      res = await deps.fetch(SEARCH_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-xsrf-token": decodeURIComponent(token),
        },
        credentials: "include",
        signal: ac.signal,
        body: JSON.stringify({ keyword: key, searchPage: 0 }),
      });
    } catch {
      // CORS 에러 (세션 만료로 로그인 페이지 redirect 시 발생)
      return {
        kind: "error",
        failure: wingFailure("NO_XSRF_TOKEN", WING_MESSAGES.NO_XSRF_TOKEN),
      };
    }

    // 본문을 읽지 않고 판정하는 경로는 남은 본문 전송을 끊는다. 큐는 실행기가
    // 돌아오면 다음 요청을 보내므로, 느린 본문 전송이 다음 요청과 겹치면 안 된다.
    // 취소가 끝나지 않아도 실행 전체 마감(aborted 와의 경쟁)이 끊는다.
    const discardBody = async () => {
      await res.body?.cancel().catch(() => {});
    };

    if (res.status === 429) {
      await discardBody();
      return { kind: "blocked" };
    }

    const contentType = res.headers.get("content-type");
    if (contentType && !contentType.includes("application/json")) {
      await discardBody();
      return { kind: "html" };
    }

    let bodyText: string;
    try {
      bodyText = await res.text();
    } catch (err) {
      return {
        kind: "error",
        failure: wingFailure(
          "PRE_MATCHING_SEARCH_FAILED",
          errorMessage(err),
        ),
      };
    }

    let data: PreMatchingSearchResponse;
    try {
      data = unwrapSearchResponse(JSON.parse(bodyText));
    } catch {
      return { kind: "html" };
    }

    if (!res.ok) {
      return {
        kind: "error",
        failure: wingFailure(
          "PRE_MATCHING_SEARCH_FAILED",
          `[${res.status}] 상품 검색 요청 실패: \n\n 잠시 후 다시 시도해주세요`,
          bodyText,
        ),
      };
    }
    return { kind: "ok", data };
  };

  try {
    const outcome = await Promise.race([run(), aborted]);
    // 마감·abort 로 생긴 실패는 어떤 모양이든 시간 초과로 본다(html 아님).
    if (outcome === "ABORTED" || ac.signal.aborted) {
      return { kind: "error", failure: timeoutFailure() };
    }
    return outcome;
  } finally {
    deps.clearTimer(timer);
    signal.removeEventListener("abort", onQueueAbort);
  }
}
