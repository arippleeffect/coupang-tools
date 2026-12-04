/** 쿠팡윙 요청 큐 상수. UI 의 「재시도 중 (n/N)」 라벨도 RATE_LIMIT_MAX_RETRIES 를 쓴다. */

/** 한 요청이 끝난 뒤 다음 요청을 보내기까지 최소 간격 */
export const SEND_INTERVAL_MS = 1000;
/** 연속 막힘 횟수별 전역 대기(마지막 값이 상한) */
export const BACKOFF_MS = [10_000, 20_000, 40_000, 60_000] as const;
/** 막힘 재시도 최대 횟수. 넘으면 RATE_LIMITED 로 끝낸다. */
export const RATE_LIMIT_MAX_RETRIES = 10;
/** 성공 결과 보관 시간 */
export const CACHE_TTL_MS = 600_000;
/** 실행기 한 번(쿠키 읽기·fetch·본문 읽기 전체) 마감 */
export const FETCH_TIMEOUT_MS = 20_000;
/** 큐의 실행 감시 — 실행기 마감이 듣지 않아도 큐가 멈추지 않게 하는 마지막 장치 */
export const EXECUTE_TIMEOUT_MS = 25_000;
/** keep-alive·PING 주기 */
export const KEEP_ALIVE_MS = 20_000;
/** 주기 PING 의 PONG 이 연속으로 이만큼 빠지면 끊김으로 본다. */
export const MISSED_PONG_LIMIT = 2;
/**
 * 한 요청이 끝난 뒤 다음 요청까지 최소 간격. SEND_INTERVAL_MS(1초) 대신 쓴다 — 요청 속도는 세션 한도
 * (WING_SESSION_LIMIT)가 막는다. 실측(2026-12-02): 이 간격 + 세션 한도로 내 IP 60건 연속 차단 0건.
 */
export const WING_BUDGET_SEND_INTERVAL_MS = 200;
/**
 * 세션(로그인) 단위 요청 한도 — 최근 WING_SESSION_WINDOW_MS 동안 WING_SESSION_LIMIT 건까지.
 * 실측(2026-12-02, 시험 6회): 짧은 시간에 20건을 보내면 21번째부터 IP를 바꿔도 429, 1분 20건을 고르게
 * 보낸 3분은 차단 0건. 실측보다 10% 아껴 18건으로 잡는다.
 */
export const WING_SESSION_LIMIT = 18;
export const WING_SESSION_WINDOW_MS = 60_000;
/** 429 를 받으면 세션 한도를 이만큼 잠근다. 실측 회복 30~31초 + 여유. */
export const WING_SESSION_COOLDOWN_MS = 35_000;
