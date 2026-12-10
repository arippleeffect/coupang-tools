import { describe, it, expect, vi } from "vitest";
import { executeWingSearch } from "./wing-search";

const SEARCH_URL =
  "https://wing.coupang.com/tenants/seller-web/post-matching/search";
const OK_DATA = { result: [{ productId: 1 }] } as any;

type Cookies = Record<string, string | undefined>;

// 공유 의존성(네트워크·쿠키·타이머)만 대역으로 둔다.
function makeDeps(opts: {
  cookies?: Cookies | (() => Cookies);
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  getCookie?: (name: string) => Promise<string | undefined>;
}) {
  const requests: { url: string; init: RequestInit }[] = [];
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const cookies = opts.cookies ?? {
    "XSRF-TOKEN": "tok",
    sxSessionId: "sess",
  };
  const deps = {
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return opts.fetch!(url, init);
    }) as unknown as typeof fetch,
    getCookie:
      opts.getCookie ??
      (async (name: string) =>
        (typeof cookies === "function" ? cookies() : cookies)[name]),
    setTimer: (fn: () => void, ms: number) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (h: unknown) => {
      (h as { cleared: boolean }).cleared = true;
    },
  };
  return { deps, requests, timers };
}

const jsonRes = (body: unknown, status = 200, type = "application/json") =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: type ? { "content-type": type } : {},
  });

const neverSettles = <T>() => new Promise<T>(() => {});

// fetch 가 signal abort 로 reject 되는 현실적인 대역
const abortableFetch =
  () => (_url: string, init: RequestInit) =>
    new Promise<Response>((_res, rej) => {
      init.signal?.addEventListener("abort", () =>
        rej(new DOMException("aborted", "AbortError")),
      );
    });

const TIMEOUT_FAILURE = {
  kind: "error",
  failure: {
    ok: false,
    code: "PRE_MATCHING_SEARCH_FAILED",
    message: "응답이 늦어 요청을 중단했습니다. 다시 시도해주세요.",
  },
};

describe("AC1 쿠키·fetch 실패와 signal", () => {
  it("XSRF 쿠키가 없으면 NO_XSRF_TOKEN 실패를 돌려주고 fetch 를 부르지 않는다", async () => {
    const { deps, requests } = makeDeps({
      cookies: { sxSessionId: "sess" },
      fetch: async () => jsonRes(OK_DATA),
    });

    const out = await executeWingSearch("k", new AbortController().signal, deps);

    expect(out).toMatchObject({
      kind: "error",
      failure: { code: "NO_XSRF_TOKEN" },
    });
    expect(requests).toHaveLength(0);
  });

  it("sxSessionId 쿠키가 없으면 NO_XSRF_TOKEN 실패를 돌려준다", async () => {
    const { deps } = makeDeps({
      cookies: { "XSRF-TOKEN": "tok" },
      fetch: async () => jsonRes(OK_DATA),
    });

    const out = await executeWingSearch("k", new AbortController().signal, deps);

    expect(out).toMatchObject({
      kind: "error",
      failure: {
        code: "NO_XSRF_TOKEN",
        message: "새 탭에서 쿠팡윙 로그인을 해주세요",
      },
    });
  });

  it("마감 전 fetch 가 throw 하면 NO_XSRF_TOKEN 실패다", async () => {
    const { deps } = makeDeps({
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });

    const out = await executeWingSearch("k", new AbortController().signal, deps);

    expect(out).toMatchObject({
      kind: "error",
      failure: { code: "NO_XSRF_TOKEN" },
    });
  });

  it("쿠키 읽기가 throw 하면 PRE_MATCHING_SEARCH_FAILED 실패다", async () => {
    const { deps } = makeDeps({
      getCookie: async () => {
        throw new Error("cookies api down");
      },
      fetch: async () => jsonRes(OK_DATA),
    });

    const out = await executeWingSearch("k", new AbortController().signal, deps);

    expect(out).toMatchObject({
      kind: "error",
      failure: {
        code: "PRE_MATCHING_SEARCH_FAILED",
        message: "cookies api down",
      },
    });
  });

  it("이미 abort 된 signal 이면 fetch 를 부르지 않고 실패한다", async () => {
    const { deps, requests } = makeDeps({ fetch: async () => jsonRes(OK_DATA) });
    const ac = new AbortController();
    ac.abort();

    const out = await executeWingSearch("k", ac.signal, deps);

    expect(out).toMatchObject(TIMEOUT_FAILURE);
    expect(requests).toHaveLength(0);
  });

  it("실행 중 signal 이 abort 되면 fetch 를 끊고 PRE_MATCHING_SEARCH_FAILED 실패다", async () => {
    const { deps, requests } = makeDeps({ fetch: abortableFetch() });
    const ac = new AbortController();

    const pending = executeWingSearch("k", ac.signal, deps);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    ac.abort();
    const out = await pending;

    expect(out).toMatchObject(TIMEOUT_FAILURE);
    expect(requests[0].init.signal?.aborted).toBe(true);
  });
});

describe("AC2 응답 판정", () => {
  const run = async (res: () => Response) => {
    const { deps } = makeDeps({ fetch: async () => res() });
    return executeWingSearch("k", new AbortController().signal, deps);
  };

  it("429 는 blocked 다", async () => {
    expect(await run(() => jsonRes({}, 429))).toEqual({ kind: "blocked" });
  });

  it("403 + text/html 은 html 이다", async () => {
    expect(await run(() => jsonRes("<html/>", 403, "text/html"))).toEqual({
      kind: "html",
    });
  });

  it("403 + 헤더 없음 + HTML 본문은 html 이다", async () => {
    expect(await run(() => jsonRes("<html/>", 403, ""))).toEqual({
      kind: "html",
    });
  });

  it("200 + text/html 은 html 이다", async () => {
    expect(await run(() => jsonRes("<html/>", 200, "text/html"))).toEqual({
      kind: "html",
    });
  });

  it("200 + 깨진 JSON 은 html 이다", async () => {
    expect(await run(() => jsonRes("{broken", 200))).toEqual({ kind: "html" });
  });

  it("500 + JSON 본문은 PRE_MATCHING_SEARCH_FAILED 이고 error 에 본문을 담는다", async () => {
    const out = await run(() => jsonRes({ msg: "boom" }, 500));

    expect(out).toEqual({
      kind: "error",
      failure: {
        ok: false,
        code: "PRE_MATCHING_SEARCH_FAILED",
        message: "[500] 상품 검색 요청 실패: \n\n 잠시 후 다시 시도해주세요",
        error: '{"msg":"boom"}',
      },
    });
  });

  it("정상 JSON 은 ok 이고 data 를 그대로 돌려준다", async () => {
    expect(await run(() => jsonRes(OK_DATA))).toEqual({
      kind: "ok",
      data: OK_DATA,
    });
  });

  it("결과가 data 로 한 번 감싸여 와도 안의 검색 결과를 돌려준다", async () => {
    const outcome = await run(() => jsonRes({ success: true, data: OK_DATA }));

    expect(outcome).toEqual({ kind: "ok", data: OK_DATA });
  });
});

describe("AC3 20초 실행 마감", () => {
  it("쿠키 읽기가 끝나지 않으면 마감에 시간 초과 실패다", async () => {
    const { deps, timers } = makeDeps({
      getCookie: () => neverSettles<string>(),
      fetch: async () => jsonRes(OK_DATA),
    });

    const pending = executeWingSearch("k", new AbortController().signal, deps);
    expect(timers.map((t) => t.ms)).toEqual([20_000]);
    timers[0].fn();

    expect(await pending).toMatchObject(TIMEOUT_FAILURE);
  });

  it("fetch 가 끝나지 않으면 마감에 abort 하고 시간 초과 실패다", async () => {
    const { deps, timers, requests } = makeDeps({ fetch: abortableFetch() });

    const pending = executeWingSearch("k", new AbortController().signal, deps);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    timers[0].fn();

    expect(await pending).toMatchObject(TIMEOUT_FAILURE);
    expect(requests[0].init.signal?.aborted).toBe(true);
  });

  it("본문 읽기가 끝나지 않으면 html 이 아니라 시간 초과 실패다", async () => {
    const hangingBody = {
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      text: () => neverSettles<string>(),
    } as unknown as Response;
    const { deps, timers, requests } = makeDeps({
      fetch: async () => hangingBody,
    });

    const pending = executeWingSearch("k", new AbortController().signal, deps);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    timers[0].fn();

    expect(await pending).toMatchObject(TIMEOUT_FAILURE);
  });

  it("본문 읽기가 abort 로 reject 돼도 html 이 아니라 시간 초과 실패다", async () => {
    const abortedBody = (init: RequestInit) =>
      ({
        status: 200,
        ok: true,
        headers: new Headers({ "content-type": "application/json" }),
        text: () =>
          new Promise<string>((_res, rej) =>
            init.signal?.addEventListener("abort", () =>
              rej(new DOMException("aborted", "AbortError")),
            ),
          ),
      }) as unknown as Response;
    const { deps, timers, requests } = makeDeps({
      fetch: async (_u, init) => abortedBody(init),
    });

    const pending = executeWingSearch("k", new AbortController().signal, deps);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    timers[0].fn();

    expect(await pending).toMatchObject(TIMEOUT_FAILURE);
  });

  it("정상 종료하면 마감 타이머를 해제한다", async () => {
    const { deps, timers } = makeDeps({ fetch: async () => jsonRes(OK_DATA) });

    await executeWingSearch("k", new AbortController().signal, deps);

    expect(timers.every((t) => t.cleared)).toBe(true);
  });
});

describe("AC2 보강 — 조기 판정 뒤 남은 본문 정리", () => {
  // 본문이 끝나지 않는 응답. 본문 스트림이 취소되면 기록한다.
  const endlessBodyRes = (status: number, type: string) => {
    const body = { cancelled: false };
    const stream = new ReadableStream<Uint8Array>({
      pull: () => neverSettles<void>(),
      cancel: () => {
        body.cancelled = true;
      },
    });
    const res = new Response(stream, {
      status,
      headers: { "content-type": type },
    });
    return { res, body };
  };

  it.each([
    ["429", 429, "application/json", { kind: "blocked" }],
    ["text/html", 200, "text/html", { kind: "html" }],
  ] as const)(
    "%s 응답이면 판정을 돌려주기 전에 남은 본문 전송을 끊는다",
    async (_name, status, type, expected) => {
      const { res, body } = endlessBodyRes(status, type);
      const { deps } = makeDeps({ fetch: async () => res });

      const out = await executeWingSearch("k", new AbortController().signal, deps);

      expect(out).toEqual(expected);
      expect(body.cancelled).toBe(true);
    },
  );

  it("본문 취소가 끝나기 전에는 판정을 돌려주지 않는다", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull: () => neverSettles<void>(),
      cancel: () => neverSettles<void>(),
    });
    const res = new Response(stream, {
      status: 429,
      headers: { "content-type": "application/json" },
    });
    const { deps } = makeDeps({ fetch: async () => res });
    const outcome = { settled: false };

    void executeWingSearch("k", new AbortController().signal, deps).then(() => {
      outcome.settled = true;
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(outcome.settled).toBe(false);
  });
});

describe("AC4 요청 모양", () => {
  it("쿠팡윙 화면과 같은 post-matching 상품 검색 요청(URL·method·헤더·credentials·body)을 보낸다", async () => {
    const { deps, requests } = makeDeps({
      cookies: { "XSRF-TOKEN": "a%2Fb%3D", sxSessionId: "sess" },
      fetch: async () => jsonRes(OK_DATA),
    });

    await executeWingSearch("키워드", new AbortController().signal, deps);

    expect(requests[0].url).toBe(SEARCH_URL);
    expect(requests[0].init).toMatchObject({
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-xsrf-token": "a/b=",
      },
      credentials: "include",
    });
    expect(requests[0].init.body).toBe(
      '{"keyword":"키워드","excludedProductIds":[],"searchPage":0,"searchOrder":"DEFAULT"}',
    );
  });
});

describe("AC5 매 호출 새 쿠키와 fetch 1번", () => {
  it("두 번째 호출은 바뀐 쿠키 값을 x-xsrf-token 에 쓴다", async () => {
    let current = "old";
    const { deps, requests } = makeDeps({
      cookies: () => ({ "XSRF-TOKEN": current, sxSessionId: "sess" }),
      fetch: async () => jsonRes(OK_DATA),
    });

    await executeWingSearch("k", new AbortController().signal, deps);
    current = "new";
    await executeWingSearch("k", new AbortController().signal, deps);

    expect(
      requests.map((r) => (r.init.headers as Record<string, string>)["x-xsrf-token"]),
    ).toEqual(["old", "new"]);
  });

  it("html 응답이어도 한 번 호출에 fetch 는 1번이다(재시도 없음)", async () => {
    const { deps, requests } = makeDeps({
      fetch: async () => jsonRes("<html/>", 200, "text/html"),
    });

    await executeWingSearch("k", new AbortController().signal, deps);

    expect(requests).toHaveLength(1);
  });
});

describe("AC1 보강 — 본문 읽기 실패·쿠키 형식", () => {
  it("abort 와 무관하게 본문 읽기가 reject 되면 그 메시지의 PRE_MATCHING_SEARCH_FAILED 실패다", async () => {
    const brokenBody = {
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      text: () => Promise.reject(new Error("body stream broken")),
    } as unknown as Response;
    const { deps } = makeDeps({ fetch: async () => brokenBody });

    const out = await executeWingSearch("k", new AbortController().signal, deps);

    expect(out).toMatchObject({
      kind: "error",
      failure: {
        code: "PRE_MATCHING_SEARCH_FAILED",
        message: "body stream broken",
      },
    });
  });

  it("XSRF 쿠키가 깨진 퍼센트 인코딩이면 NO_XSRF_TOKEN 이고 fetch 를 부르지 않는다", async () => {
    const { deps, requests } = makeDeps({
      cookies: { "XSRF-TOKEN": "%E0%A4%A", sxSessionId: "sess" },
      fetch: async () => jsonRes(OK_DATA),
    });

    const out = await executeWingSearch("k", new AbortController().signal, deps);

    expect(out).toMatchObject({
      kind: "error",
      failure: { code: "NO_XSRF_TOKEN" },
    });
    expect(requests).toHaveLength(0);
  });
});

describe("AC3 보강 — 리스너·타이머 정리", () => {
  it("정상 종료 뒤 큐 signal 을 abort 해도 끝난 fetch 의 signal 은 aborted 가 아니다", async () => {
    const { deps, requests } = makeDeps({ fetch: async () => jsonRes(OK_DATA) });
    const queue = new AbortController();

    await executeWingSearch("k", queue.signal, deps);
    queue.abort();

    expect(requests[0].init.signal?.aborted).toBe(false);
  });

  it("쿠키 없음 경로에서도 마감 타이머를 해제한다", async () => {
    const { deps, timers } = makeDeps({
      cookies: {},
      fetch: async () => jsonRes(OK_DATA),
    });

    await executeWingSearch("k", new AbortController().signal, deps);

    expect(timers.every((t) => t.cleared)).toBe(true);
  });

  it("쿠키 읽기가 마감 뒤에 끝나면 fetch 를 부르지 않고 시간 초과 실패다", async () => {
    let releaseCookies!: () => void;
    const cookiesReady = new Promise<void>((r) => (releaseCookies = r));
    const { deps, timers, requests } = makeDeps({
      getCookie: async (name) => {
        await cookiesReady;
        return { "XSRF-TOKEN": "tok", sxSessionId: "sess" }[name];
      },
      fetch: async () => jsonRes(OK_DATA),
    });
    const pending = executeWingSearch("k", new AbortController().signal, deps);
    timers[0].fn();

    releaseCookies();
    const out = await pending;
    await new Promise((r) => setTimeout(r, 0));

    expect(out).toMatchObject(TIMEOUT_FAILURE);
    expect(requests).toHaveLength(0);
  });

  it("실행 중 큐 abort 경로에서도 마감 타이머를 해제한다", async () => {
    const { deps, timers, requests } = makeDeps({ fetch: abortableFetch() });
    const queue = new AbortController();

    const pending = executeWingSearch("k", queue.signal, deps);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    queue.abort();
    await pending;

    expect(timers.every((t) => t.cleared)).toBe(true);
  });
});
