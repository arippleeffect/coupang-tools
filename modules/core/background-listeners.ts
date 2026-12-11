import { MESSAGE_TYPE } from "@/types";
import { WING_PROXY_CONTRACT } from "./wing-proxy-contract";
import type { WingQueue } from "./wing-queue";
import type { LatchedWingExecutor } from "./wing-executor";

const LICENSE_STORAGE_KEY = "ct_license";

type GetCookie = (name: string) => Promise<string | undefined | null>;

type BrowserEvent<A extends unknown[]> = {
  addListener(fn: (...args: A) => unknown): void;
};

type CookieChangeInfo = { removed: boolean; cookie: { name: string; domain: string }; cause: string };
type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;

/** 값의 SHA-256 앞 16자. 래치가 원문(토큰 · 쿠키)을 비교값으로 들고 있지 않게 한다. 값이 없으면 undefined. */
export async function fingerprint(value: string | undefined): Promise<string | undefined> {
  if (!value) return undefined;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

/** 계약 쿠키(쿠팡윙 세션) 값을 이어 붙인 지문. 쿠키가 하나라도 없으면 undefined. */
export async function readSessionFingerprint(getCookie: GetCookie): Promise<string | undefined> {
  const values: string[] = [];
  for (const name of WING_PROXY_CONTRACT.cookieNames) {
    const value = await getCookie(name);
    if (!value) return undefined;
    values.push(`${name}=${value}`);
  }
  return fingerprint(values.join("; "));
}

/**
 * 목록 지표보기 메시지. content script 로는 쿠키 값을 보내지 않고 쿠팡윙 세션이 있는지만 보낸다.
 */
export async function buildViewMetricsMessage(tabId: number, getCookie: GetCookie) {
  let hasSession = true;
  for (const name of WING_PROXY_CONTRACT.cookieNames) {
    if (!(await getCookie(name))) hasSession = false;
  }
  return { type: MESSAGE_TYPE.VIEW_PRODUCT_METRICS, tab: tabId, hasSession };
}

/**
 * 실행기가 래치를 걸 때 부르는 콜백. 래치를 건 실패는 대기자에게 그대로 전해야 하므로
 * 세대 전환(resetGeneration — 대기자 CANCELLED)이 아니라 캐시만 비운다.
 * 라이선스 실패면 검증 캐시도 비워, 다음 사용자 동작에서 서버에 다시 물어 기존 라이선스 안내 · 삭제 흐름을 탄다.
 */
export function createExecutorCallbacks(deps: {
  queue: Pick<WingQueue, "clearCache">;
  invalidateValidationCache: () => void;
}) {
  return {
    onLicenseBlocked: () => {
      deps.invalidateValidationCache();
      deps.queue.clearCache();
    },
    onSessionExpired: () => deps.queue.clearCache(),
  };
}

const isWingDomain = (domain: string) => {
  const host = domain.replace(/^\./, "");
  return host === "coupang.com" || host.endsWith(".coupang.com");
};

/**
 * 세션 · 라이선스 전환을 큐와 실행기 래치에 알린다.
 * - 계약 쿠키(쿠팡윙 세션) 값이 실제로 바뀌면(생성 · 변경 · 삭제) 큐 세대를 바꾸고 세션 래치를 다시 본다.
 *   서버가 같은 값으로 쿠키를 다시 쓰면 Chrome 은 덮어쓰기 삭제 + 추가 이벤트를 내는데, 이때 세대를 바꾸면
 *   쿠팡윙을 둘러보기만 해도 진행 중인 목록 요청이 끊긴다. 그래서 세션 지문이 달라질 때만 반응한다.
 * - 저장된 라이선스가 생성 · 교체 · 삭제되면 큐 세대를 바꾸고 메뉴를 다시 만든다.
 *   교체면 라이선스 래치를 푼다(삭제면 유지 — 다시 활성화할 때까지 막는다).
 */
export function registerBackgroundListeners(deps: {
  cookies: { onChanged: BrowserEvent<[CookieChangeInfo]> };
  storage: { onChanged: BrowserEvent<[StorageChanges, string]> };
  queue: Pick<WingQueue, "resetGeneration">;
  executor: Pick<LatchedWingExecutor, "releaseLicenseLatch" | "reevaluateSessionLatch">;
  /** 지금 계약 쿠키 값으로 만든 세션 지문(readSessionFingerprint) */
  getSessionFingerprint: () => Promise<string | undefined>;
  /** 라이선스가 바뀌었을 때 할 일(메뉴 다시 만들기) */
  onLicenseChanged: () => unknown;
}): void {
  const cookieNames: readonly string[] = WING_PROXY_CONTRACT.cookieNames;

  // 마지막으로 본 세션 지문. 등록 시점 값에서 시작한다.
  let lastSession: Promise<string | undefined> = deps.getSessionFingerprint();

  deps.cookies.onChanged.addListener(async ({ removed, cookie, cause }) => {
    if (!cookieNames.includes(cookie.name) || !isWingDomain(cookie.domain)) return;
    // 덮어쓰기의 삭제 반쪽 — 곧 이어지는 추가 이벤트에서 판단한다.
    if (removed && cause === "overwrite") return;
    const previous = await lastSession;
    const current = deps.getSessionFingerprint();
    lastSession = current;
    if ((await current) === previous) return;
    deps.queue.resetGeneration();
    await deps.executor.reevaluateSessionLatch();
  });

  deps.storage.onChanged.addListener(async (changes, areaName) => {
    const change = changes[LICENSE_STORAGE_KEY];
    if (areaName !== "local" || !change) return;
    if (change.oldValue !== undefined && change.newValue !== undefined) {
      deps.executor.releaseLicenseLatch();
    }
    deps.queue.resetGeneration();
    await deps.onLicenseChanged();
  });
}
