import type { PreMatchingSearchResponse } from "@/types";

/** 쿠팡윙 요청 큐가 돌려주는 실패 코드. content 의 기존 판정은 `code`·`message` 로 동작한다. */
export type WingErrorCode =
  | "NO_XSRF_TOKEN"
  | "NO_PRODUCT_ID"
  | "PRE_MATCHING_SEARCH_FAILED"
  | "RATE_LIMITED"
  | "CANCELLED"
  | "QUEUE_DISCONNECTED"
  | "SEARCH_RESTRICTED";

export type WingFailure = {
  ok: false;
  code: WingErrorCode;
  message: string;
  /** 세부 정보. 없으면 message 와 같은 값이다. */
  error: string;
};

export type QueueResult =
  | { ok: true; data: PreMatchingSearchResponse }
  | WingFailure;

/** 실행기(한 번의 쿠팡윙 요청) 판정 결과. 재시도·대기는 큐가 정한다. */
export type WingOutcome =
  | { kind: "ok"; data: PreMatchingSearchResponse }
  | { kind: "blocked" }
  | { kind: "html" }
  | { kind: "error"; failure: WingFailure };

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
  // 「로그인」 글자가 있지만 로그인 안내 판정(isLoginRequiredError)은 이 코드를 로그인 안내로 보지 않는다.
  SEARCH_RESTRICTED:
    "쿠팡윙에서 이 계정의 상품 검색을 일시 제한해 지표를 불러올 수 없어요. 다른 계정으로 로그인하거나 제한이 풀린 뒤 다시 시도해 주세요.",
} as const;

/** 상품 검색 제한(SEARCH_RESTRICTED) 토스트 제목. 다시 눌러도 소용없으니 「요청 실패」 대신 쓴다. */
export const SEARCH_RESTRICTED_TITLE = "지표를 볼 수 없는 계정";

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
