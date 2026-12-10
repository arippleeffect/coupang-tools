export const SELECTORS = {
  PRODUCT_LIST: "#product-list",
  PRODUCT_UNIT: ".ProductUnit_productUnit__Qd6sv",
  // 카드(2026-12 모양) 상품명. 클래스 끝 해시가 바뀌어도 잡도록 앞부분만 맞춘다.
  PRODUCT_NAME: '[class*="ProductUnit_productNameV2__"]',
  AD_MARK: ".AdMark_adMark__KPMsC",

  PRODUCT_DETAIL_CONTAINER: ".prod-atf-contents",

  CT_METRICS: ".ct-metrics",
  CT_HELLO: ".ct-hello",
  CT_PRODINFO: ".ct-prodinfo",
  CT_TOAST: "#ct-toast",
} as const;

export const STYLE_IDS = {
  METRICS: "ct-metrics-style",
  HELLO: "ct-hello-style",
  TOAST: "ct-toast-style",
} as const;

export const URL_PATTERNS = {
  PRODUCT_DETAIL: /\/products\/(\d+)/,
  CATEGORY: "https://www.coupang.com/np/categories/",
  WING_BASE: "https://wing.coupang.com",
} as const;
