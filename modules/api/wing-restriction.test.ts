import { describe, it, expect } from "vitest";
import { fetchSearchRestriction } from "./wing-restriction";

const APP_DATA_URL =
  "https://wing.coupang.com/tenants/seller-web/vendor-inventory/form/app-data.js";

const appDataScript = (flag: string) =>
  `;var __PAGE_APP_DATA__ = {"enableDGListingforRG":false,${flag}"enableAiListing":false};`;

const scriptRes = (body: string, status = 200, type = "text/javascript") =>
  new Response(body, { status, headers: type ? { "content-type": type } : {} });

// 공유 의존성(네트워크·타이머)만 대역으로 둔다.
function makeDeps(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  const requests: { url: string; init: RequestInit }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const deps = {
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return fetchImpl(url, init);
    }) as unknown as typeof fetch,
    setTimer: (fn: () => void, ms: number) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimer: () => {},
  };
  return { deps, requests, timers };
}

describe("카탈로그 매칭 제한 확인", () => {
  it("응답의 제한 값이 true 면 제한으로 판정한다", async () => {
    const { deps } = makeDeps(async () =>
      scriptRes(appDataScript(`"isProductSearchApiRestricted":true,`)),
    );

    const result = await fetchSearchRestriction(deps);

    expect(result).toBe("RESTRICTED");
  });

  it("응답의 제한 값이 false 면 허용으로 판정한다", async () => {
    const { deps } = makeDeps(async () =>
      scriptRes(appDataScript(`"isProductSearchApiRestricted" : false,`)),
    );

    const result = await fetchSearchRestriction(deps);

    expect(result).toBe("ALLOWED");
  });

  it("응답에 제한 값이 없으면 알 수 없음으로 판정한다", async () => {
    const { deps } = makeDeps(async () => scriptRes(appDataScript("")));

    const result = await fetchSearchRestriction(deps);

    expect(result).toBe("UNKNOWN");
  });

  it("로그인 화면(HTML)이 오면 알 수 없음으로 판정한다", async () => {
    const { deps } = makeDeps(async () =>
      scriptRes(
        `<html>"isProductSearchApiRestricted":true</html>`,
        200,
        "text/html;charset=UTF-8",
      ),
    );

    const result = await fetchSearchRestriction(deps);

    expect(result).toBe("UNKNOWN");
  });

  it("성공이 아닌 상태 코드면 알 수 없음으로 판정한다", async () => {
    const { deps } = makeDeps(async () =>
      scriptRes(appDataScript(`"isProductSearchApiRestricted":true,`), 500),
    );

    const result = await fetchSearchRestriction(deps);

    expect(result).toBe("UNKNOWN");
  });

  it("네트워크 오류면 알 수 없음으로 판정한다", async () => {
    const { deps } = makeDeps(async () => {
      throw new TypeError("Failed to fetch");
    });

    const result = await fetchSearchRestriction(deps);

    expect(result).toBe("UNKNOWN");
  });

  it("마감 시간이 지나면 요청을 끊고 알 수 없음으로 판정한다", async () => {
    const { deps, timers } = makeDeps(
      (_url, init) =>
        new Promise<Response>((_res, rej) => {
          init.signal?.addEventListener("abort", () =>
            rej(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const pending = fetchSearchRestriction(deps);

    timers.forEach((t) => t.fn());

    expect(await pending).toBe("UNKNOWN");
  });

  it("상품 등록 화면 설정 스크립트를 로그인 쿠키와 함께 GET 으로 요청한다", async () => {
    const { deps, requests } = makeDeps(async () =>
      scriptRes(appDataScript(`"isProductSearchApiRestricted":false,`)),
    );

    await fetchSearchRestriction(deps);

    expect(requests).toEqual([
      {
        url: APP_DATA_URL,
        init: expect.objectContaining({ method: "GET", credentials: "include" }),
      },
    ]);
  });
});
