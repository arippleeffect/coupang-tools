import {
  QTY_INFO_CAPTURE_SOURCE,
  matchQuantityInfoUrl,
} from "./quantity-info-capture";

/**
 * quantity-info 응답을 캡처해 격리 월드로 전달할 postMessage payload 를 만든다.
 * 매칭되지 않는 URL 이면 null 을 반환한다.
 * @param url - 응답 URL
 * @param bodyJson - 파싱된 응답 본문
 */
export function buildCaptureMessage(
  url: string,
  bodyJson: unknown,
): {
  source: string;
  productId: string;
  vendorItemId: string;
  payload: unknown;
} | null {
  const match = matchQuantityInfoUrl(url);
  if (!match) return null;
  return {
    source: QTY_INFO_CAPTURE_SOURCE,
    productId: match.productId,
    vendorItemId: match.vendorItemId,
    payload: bodyJson,
  };
}

let interceptorInstalled = false;

function postCapture(url: string, bodyJson: unknown): void {
  try {
    const message = buildCaptureMessage(url, bodyJson);
    if (message) {
      window.postMessage(message, "*");
    }
  } catch {
    // 페이지에 예외 전파 방지
  }
}

/**
 * MAIN world 에서 페이지가 발생시키는 quantity-info 요청의 응답을 수동 가로챈다.
 * window.fetch 와 XMLHttpRequest 를 패치하되 원본 동작은 절대 훼손하지 않는다
 * (fetch 는 원 Response 를 그대로 반환하고, 캡처는 response.clone() 으로 읽는다).
 * 모든 후킹은 try/catch 로 감싸 페이지에 예외를 전파하지 않으며, 중복 설치를 막는다.
 */
export function installPageNetworkInterceptor(): void {
  if (interceptorInstalled) return;
  interceptorInstalled = true;

  try {
    patchFetch();
  } catch {
    // 페이지에 예외 전파 방지
  }

  try {
    patchXhr();
  } catch {
    // 페이지에 예외 전파 방지
  }
}

function patchFetch(): void {
  const originalFetch = window.fetch;
  if (typeof originalFetch !== "function") return;

  window.fetch = function (
    this: unknown,
    ...args: Parameters<typeof fetch>
  ): Promise<Response> {
    const promise = originalFetch.apply(this, args);
    promise.then(
      (response) => {
        try {
          const url = response.url;
          if (matchQuantityInfoUrl(url)) {
            response
              .clone()
              .json()
              .then(
                (json) => postCapture(url, json),
                () => {},
              );
          }
        } catch {
          // 페이지에 예외 전파 방지
        }
      },
      () => {},
    );
    return promise;
  };
}

function patchXhr(): void {
  const XHR = window.XMLHttpRequest;
  if (typeof XHR !== "function") return;

  const originalOpen = XHR.prototype.open;
  const originalSend = XHR.prototype.send;

  XHR.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    try {
      (this as unknown as { __ctCaptureUrl?: string }).__ctCaptureUrl =
        typeof url === "string" ? url : url.toString();
    } catch {
      // 페이지에 예외 전파 방지
    }
    return (originalOpen as unknown as (...a: unknown[]) => unknown).apply(this, [
      method,
      url,
      ...rest,
    ]);
  };

  XHR.prototype.send = function (this: XMLHttpRequest, ...args: unknown[]) {
    try {
      const url = (this as unknown as { __ctCaptureUrl?: string })
        .__ctCaptureUrl;
      if (url && matchQuantityInfoUrl(url)) {
        this.addEventListener("load", () => {
          try {
            const text = this.responseText;
            if (text) {
              postCapture(url, JSON.parse(text));
            }
          } catch {
            // 페이지에 예외 전파 방지
          }
        });
      }
    } catch {
      // 페이지에 예외 전파 방지
    }
    return (originalSend as unknown as (...a: unknown[]) => unknown).apply(
      this,
      args,
    );
  };
}
