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
 * 한 요청이 끝난 뒤 다음 요청까지 최소 간격. SEND_INTERVAL_MS(1초) 대신 쓴다.
 * 1분 10건을 몰아 보내지 않고 고르게 나누도록 60초 / 10건 = 6초로 둔다(2026-12-04).
 * 간격은 이전 요청이 끝난 때부터 세므로 실제 속도는 1분 10건보다 조금 느리다.
 * 이전 값 200ms(1분 18건을 몰아 보냄)를 쓰던 계정 중 일부가 「비정상적인 상품 등록 활동 감지 →
 * 7일간 카탈로그 매칭 제한」을 받았다. 요청 속도가 원인인지는 확인하지 못했다.
 */
export const WING_BUDGET_SEND_INTERVAL_MS = 6_000;
/**
 * 세션(로그인) 단위 요청 한도 — 최근 WING_SESSION_WINDOW_MS 동안 WING_SESSION_LIMIT 건까지.
 * 실측(2026-12-02, 시험 6회): 짧은 시간에 20건을 보내면 21번째부터 IP를 바꿔도 429, 1분 20건을 고르게
 * 보낸 3분은 차단 0건. 2026-12-04 에 18건에서 10건으로 낮췄다(위 간격과 같은 이유).
 * 간격(6초)이 평소 속도를 정하고, 이 한도는 서비스 워커 재시작 같은 예외에서 넘치지 않게 하는 안전장치다.
 */
export const WING_SESSION_LIMIT = 10;
export const WING_SESSION_WINDOW_MS = 60_000;
/** 429 를 받으면 세션 한도를 이만큼 잠근다. 실측 회복 30~31초 + 여유. */
export const WING_SESSION_COOLDOWN_MS = 35_000;
/**
 * 카탈로그 매칭 제한 확인 결과를 같은 로그인 세션에서 다시 쓰는 시간.
 * 제한은 7일 단위라 10분 동안은 새로 묻지 않는다.
 */
export const RESTRICTION_CHECK_TTL_MS = 600_000;
/**
 * 제한 확인 요청 마감. 검색 실행기 마감(FETCH_TIMEOUT_MS)과 합쳐도
 * 큐 실행 감시(EXECUTE_TIMEOUT_MS) 안에 들어와야 한다.
 */
export const RESTRICTION_CHECK_TIMEOUT_MS = 3_000;
