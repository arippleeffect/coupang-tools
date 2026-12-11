import type { WingProxyItem } from "@/modules/core/wing-proxy-contract";

/** wing-proxy 성공 응답에서 익스텐션이 쓰는 부분. */
export type WingProxyResult = { items: WingProxyItem[] };

/** 쿠팡윙 요청 큐가 돌려주는 실패 코드. content 의 기존 판정은 `code`·`message` 로 동작한다. */
export type WingErrorCode =
  | "NO_XSRF_TOKEN"
  | "NO_PRODUCT_ID"
  | "PRE_MATCHING_SEARCH_FAILED"
  | "RATE_LIMITED"
  | "CANCELLED"
  | "QUEUE_DISCONNECTED"
  | "LICENSE_INVALID";

export type WingFailure = {
  ok: false;
  code: WingErrorCode;
  message: string;
  /** 세부 정보. 없으면 message 와 같은 값이다. */
  error: string;
};

export type QueueResult =
  | { ok: true; data: WingProxyResult }
  | WingFailure;

/** 실행기(한 번의 쿠팡윙 요청) 판정 결과. 재시도·대기는 큐가 정한다. */
export type WingOutcome =
  | { kind: "ok"; data: WingProxyResult }
  | { kind: "blocked" }
  | { kind: "html" }
  /** sessionExpired 는 쿠팡이 세션을 거절했을 때만 true 다(쿠키가 없을 때와 구분해 세션 래치를 건다). */
  | { kind: "error"; failure: WingFailure; sessionExpired?: true };

/** content ↔ background 포트 이름 */
export const WING_QUEUE_PORT_NAME = "wing-queue";

/** content → background */
export type WingClientMessage =
  | { type: "ENQUEUE"; clientReqId: string; keyword: string }
  | { type: "CANCEL"; clientReqIds: string[] }
  | { type: "PING"; seq: number };

/** background 가 owner 별로 알리는 대기 상태 */
/**
 * background 가 owner 별로 알리는 대기 상태.
 * waitReason 은 한도를 지키려고 스스로 기다릴 때만 "limit" 이다. 없으면 막힘(429) 대기다.
 */
export type WingQueueStatus = { pausedUntil: number | null; remaining: number; waitReason?: "limit" };

/** background → content */
export type WingHostMessage =
  | { type: "ATTEMPT"; clientReqId: string; attempt: number }
  | { type: "RESULT"; clientReqId: string; result: QueueResult }
  | ({ type: "STATUS" } & WingQueueStatus)
  | { type: "PONG"; seq: number; workerEpoch: string; pending: string[] };

export const WING_MESSAGES = {
  RATE_LIMITED: "요청이 많아 잠시 후 다시 시도해주세요.",
  CANCELLED: "요청을 중지했습니다.",
  QUEUE_DISCONNECTED: "요청이 중단되었습니다. 다시 시도해주세요.",
  NO_PRODUCT_ID: "키워드가 없습니다.",
  NO_XSRF_TOKEN: "새 탭에서 쿠팡윙 로그인을 해주세요",
  TIMEOUT: "응답이 늦어 요청을 중단했습니다. 다시 시도해주세요.",
  SEARCH_FAILED: "상품 검색 요청 실패: \n\n 잠시 후 다시 시도해주세요",
  // 「로그인」 글자를 넣지 않는다 — 로그인 안내 판정(isLoginRequiredError)이 문구로도 판정한다.
  LICENSE_INVALID: "라이선스 확인이 필요합니다. 다시 인증해 주세요.",
  PROXY_DISABLED: "지표 조회가 잠시 중단되었습니다.",
  UPDATE_REQUIRED: "익스텐션을 업데이트해 주세요.",
} as const;

export function wingFailure(
  code: WingErrorCode,
  message: string,
  error?: string,
): WingFailure {
  return { ok: false, code, message, error: error ?? message };
}

/** 시간 초과(실행기 마감·큐 실행 감시)는 일반 실패 코드로 보낸다. */
export function timeoutFailure(): WingFailure {
  return wingFailure("PRE_MATCHING_SEARCH_FAILED", WING_MESSAGES.TIMEOUT);
}

/** 네트워크 요청 없이 즉시 끝난 결과(래치 단락). 큐가 다음 전송 간격을 두지 않는 표시다. */
const instantOutcomes = new WeakSet<WingOutcome>();

export function markInstantOutcome(outcome: WingOutcome): WingOutcome {
  instantOutcomes.add(outcome);
  return outcome;
}

export function isInstantOutcome(outcome: WingOutcome): boolean {
  return instantOutcomes.has(outcome);
}
