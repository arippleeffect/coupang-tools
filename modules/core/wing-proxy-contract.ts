// wing-proxy 공유 계약 — 프록시(doncrew-api)와 익스텐션(coupang-tools)이 같은 바이트로 둔다.
// 프록시 자체 이름(응답 칸 · 오류 코드)과 익스텐션이 브라우저에서 읽는 쿠키 이름만 담는다.
// 쿠팡 주소 · 쿠팡 응답 칸 이름은 넣지 않는다(프록시 전용 upstream-map.ts 에만 있다).
// 의존성 없는 상수 모듈이라 Deno · wxt · vitest 어디서나 그대로 import 한다.

export const WING_PROXY_CONTRACT = {
  version: 1,
  cookieNames: ["sxSessionId"],
  itemKeys: {
    pid: "int",
    iid: "int",
    brand: "string",
    price: "number",
    sales28d: "number",
    views28d: "number",
  },
  errorCodes: [
    "ORIGIN_FORBIDDEN",
    "PROXY_DISABLED",
    "INTERNAL_ERROR",
    "METHOD_NOT_ALLOWED",
    "PAYLOAD_TOO_LARGE",
    "REQUEST_TIMEOUT",
    "INVALID_REQUEST",
    "LICENSE_INVALID",
    "PROXY_RATE_LIMITED",
    "PROXY_BUSY",
    "UPSTREAM_BLOCKED",
    "SESSION_EXPIRED",
    "UPSTREAM_TIMEOUT",
    "UPSTREAM_ERROR",
  ],
} as const;

export type WingProxyErrorCode = typeof WING_PROXY_CONTRACT.errorCodes[number];
export type WingProxyCookieName = typeof WING_PROXY_CONTRACT.cookieNames[number];

/** 프록시 성공 응답 `{ version, items }` 의 항목. pid · iid 만 늘 있고 나머지는 값이 있을 때만 있다. */
export type WingProxyItem = {
  pid: number;
  iid: number;
  brand?: string;
  price?: number;
  sales28d?: number;
  views28d?: number;
};
