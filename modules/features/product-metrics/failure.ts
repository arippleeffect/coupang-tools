import { isLoginRequiredError } from "@/modules/features/login/login-handler";

/**
 * 카드 요청 실패 분류.
 * - LOGIN: 쿠팡윙 로그인 안내
 * - EMPTY: 매칭 상품 없음
 * - FAIL_SILENT: 중지·연결 끊김 — 토스트 없이 재시도 버튼만
 * - FAIL_TOAST: 그 밖 — 재시도 버튼 경로에서는 토스트도 띄운다
 */
export type CardFailure = "LOGIN" | "EMPTY" | "FAIL_SILENT" | "FAIL_TOAST";

export function toCardFailure(err: any): CardFailure {
  const code = err?.code;
  if (code === "CANCELLED" || code === "QUEUE_DISCONNECTED") return "FAIL_SILENT";
  if (isLoginRequiredError(err)) return "LOGIN";
  if (code === "EMPTY") return "EMPTY";
  return "FAIL_TOAST";
}
