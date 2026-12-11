import { FETCH_TIMEOUT_MS } from "@/modules/core/wing-queue-config";
import {
  timeoutFailure,
  wingFailure,
  WING_MESSAGES,
  type WingOutcome,
} from "@/modules/core/wing-queue-types";
import { WING_PROXY_CONTRACT } from "@/modules/core/wing-proxy-contract";
import { SUPABASE_KEY, SUPABASE_URL } from "@/modules/core/supabase-config";
import { getLicense } from "@/modules/core/license-storage";
import { getOrCreateDeviceId } from "@/modules/core/device-id";

// 쿠팡윙 상품 검색은 익스텐션이 쿠팡을 직접 부르지 않고 Supabase edge function(product-metrics)에
// 라이선스 · 기기 ID · 키워드 · 쿠팡윙 세션 쿠키를 보내 서버가 대신 한 번 호출한다(통과형 · 무저장).
// 쿠팡 주소 · 요청 꼴 · 응답 칸 이름은 프록시에만 있고, 여기서는 프록시 자체 이름(공유 계약)만 쓴다.
//
// 형사 리스크 고지(정보통신망법 제48조 제1항, 대법원 2005도870): 운영자 서버가 사용자 세션으로
// 쿠팡에 접속하는 것은 제3자 접속이라 원칙적으로 정당한 접근권한이 없다. 이용자 승낙만으로는
// 부족하고, 「이용자의 사자(使者)·사실행위 대행으로서 이용자 의도·이익을 위해 사회통념상 본인이
// 직접 쓰는 것과 같은 경우」에만 예외가 인정된다. 그래서 이 경로는 사용자 클릭 1회 = 호출 1회,
// 자기 데이터만, 무저장 통과로만 써야 하고 자동·반복 수집이나 데이터 pooling 에 쓰면 안 된다.

const WING_ORIGIN = "https://wing.coupang.com";

type StoredLicense = { system?: string; activationToken: string } | null;

type WingSearchDeps = {
  supabaseUrl: string;
  supabaseKey: string;
  fetch: typeof fetch;
  getCookie: (name: string) => Promise<string | undefined | null>;
  getLicense: () => Promise<StoredLicense>;
  getOrCreateDeviceId: () => Promise<string>;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

// 전역 `browser` 는 호출 때 읽는다(import 시점에 읽으면 vitest 에서 깨진다).
const defaultDeps = (): WingSearchDeps => ({
  supabaseUrl: SUPABASE_URL,
  supabaseKey: SUPABASE_KEY,
  fetch: (input, init) => fetch(input, init),
  getCookie: async (name) =>
    (await browser.cookies.get({ name, url: WING_ORIGIN }))?.value,
  getLicense,
  getOrCreateDeviceId,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

const searchFailed = (detail: string): WingOutcome => ({
  kind: "error",
  failure: wingFailure("PRE_MATCHING_SEARCH_FAILED", WING_MESSAGES.SEARCH_FAILED, detail),
});

const errorMessage = (err: unknown) =>
  err && typeof err === "object" && "message" in err
    ? String((err as { message: unknown }).message)
    : String(err);

/** 프록시 응답(상태 · JSON)을 오류 코드 표대로 WingOutcome 으로 바꾼다. 계약 밖 모양은 모두 일반 실패다. */
function mapProxyResponse(status: number, json: unknown): WingOutcome {
  const body = json && typeof json === "object" ? (json as Record<string, unknown>) : null;
  if (status === 200 && body && "version" in body) {
    if (body.version !== WING_PROXY_CONTRACT.version) {
      return {
        kind: "error",
        failure: wingFailure("PRE_MATCHING_SEARCH_FAILED", WING_MESSAGES.UPDATE_REQUIRED),
      };
    }
    if (!Array.isArray(body.items)) return searchFailed("[200] items 없음");
    return { kind: "ok", data: { items: body.items } };
  }

  const code = typeof body?.code === "string" ? body.code : null;
  switch (code) {
    case "PROXY_RATE_LIMITED":
    case "PROXY_BUSY":
    case "UPSTREAM_BLOCKED":
      return { kind: "blocked" };
    case "SESSION_EXPIRED":
      return {
        kind: "error",
        failure: wingFailure("NO_XSRF_TOKEN", WING_MESSAGES.NO_XSRF_TOKEN),
        sessionExpired: true,
      };
    case "LICENSE_INVALID":
      return {
        kind: "error",
        failure: wingFailure("LICENSE_INVALID", WING_MESSAGES.LICENSE_INVALID),
      };
    case "UPSTREAM_TIMEOUT":
      return { kind: "error", failure: timeoutFailure() };
    case "PROXY_DISABLED":
      return {
        kind: "error",
        failure: wingFailure("PRE_MATCHING_SEARCH_FAILED", WING_MESSAGES.PROXY_DISABLED),
      };
    default:
      return searchFailed(`[${status}] ${code ?? "계약 밖 응답"}`);
  }
}

/**
 * wing-proxy 로 상품 검색을 정확히 1번 보내고 결과를 판정만 한다.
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
    let license: StoredLicense;
    let deviceId: string;
    const cookies: Record<string, string> = {};
    let missingCookie = false;
    try {
      license = await deps.getLicense();
      deviceId = await deps.getOrCreateDeviceId();
      for (const name of WING_PROXY_CONTRACT.cookieNames) {
        const value = await deps.getCookie(name);
        if (value) cookies[name] = value;
        else missingCookie = true;
      }
    } catch (err) {
      return searchFailed(errorMessage(err));
    }
    if (!license?.activationToken || !deviceId) {
      return {
        kind: "error",
        failure: wingFailure("LICENSE_INVALID", WING_MESSAGES.LICENSE_INVALID),
      };
    }
    if (missingCookie) {
      return {
        kind: "error",
        failure: wingFailure("NO_XSRF_TOKEN", WING_MESSAGES.NO_XSRF_TOKEN),
      };
    }
    // 프록시 계약은 키워드 1-200자·제어문자 없음만 받는다. 어긋나면 400 으로 매번 실패하므로 맞춰서 보낸다.
    // eslint-disable-next-line no-control-regex
    const keyword = key.replace(/[\x00-\x1F\x7F]/g, " ").trim().slice(0, 200).trim();
    if (!keyword) return searchFailed("검색어가 비어 있음");
    // 저장소 · 쿠키를 기다리는 사이 마감·큐 abort 가 났으면 요청을 보내지 않는다.
    if (ac.signal.aborted) return { kind: "error", failure: timeoutFailure() };

    let res: Response;
    try {
      res = await deps.fetch(`${deps.supabaseUrl}/functions/v1/product-metrics`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${deps.supabaseKey}`,
          apikey: deps.supabaseKey,
          "content-type": "application/json",
        },
        credentials: "omit",
        signal: ac.signal,
        body: JSON.stringify({
          system: license.system === "A" ? "A" : "B",
          activationToken: license.activationToken,
          deviceId,
          keyword,
          cookies,
        }),
      });
    } catch (err) {
      // 프록시 경유 뒤의 fetch 예외는 Origin 거부 · 네트워크 장애다(로그인 안내가 아니다).
      return searchFailed(errorMessage(err));
    }

    let bodyText: string;
    try {
      bodyText = await res.text();
    } catch (err) {
      return searchFailed(errorMessage(err));
    }

    let json: unknown;
    try {
      json = JSON.parse(bodyText);
    } catch {
      return searchFailed(`[${res.status}] 비JSON 응답`);
    }
    return mapProxyResponse(res.status, json);
  };

  try {
    const outcome = await Promise.race([run(), aborted]);
    // 마감·abort 로 생긴 실패는 어떤 모양이든 시간 초과로 본다.
    if (outcome === "ABORTED" || ac.signal.aborted) {
      return { kind: "error", failure: timeoutFailure() };
    }
    return outcome;
  } finally {
    deps.clearTimer(timer);
    signal.removeEventListener("abort", onQueueAbort);
  }
}
