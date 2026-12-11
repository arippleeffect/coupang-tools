import { describe, it, expect } from "vitest";
import { executeWingSearch } from "./wing-search";
import { WING_PROXY_CONTRACT } from "@/modules/core/wing-proxy-contract";

const SUPABASE_URL = "https://proj.supabase.co";
const SUPABASE_KEY = "anon-key";
const PROXY_URL = `${SUPABASE_URL}/functions/v1/product-metrics`;
const ITEMS = [{ pid: 1, iid: 2, brand: "b", views28d: 10, sales28d: 3 }];
const COOKIE_VALUES: Record<string, string> = Object.fromEntries(
  WING_PROXY_CONTRACT.cookieNames.map((name, i) => [name, `cookie-${i}`]),
);

const GENERIC_MESSAGE = "상품 검색 요청 실패: \n\n 잠시 후 다시 시도해주세요";
const TIMEOUT_MESSAGE = "응답이 늦어 요청을 중단했습니다. 다시 시도해주세요.";
const LICENSE_MESSAGE = "라이선스 확인이 필요합니다. 다시 인증해 주세요.";
const LOGIN_MESSAGE = "새 탭에서 쿠팡윙 로그인을 해주세요";

type License = { system: string; activationToken: string } | null;

// 프록시(비관리 외부 의존성)·쿠키·저장소·타이머만 대역으로 둔다.
function makeDeps(
  opts: {
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
    cookies?: Record<string, string | undefined>;
    getCookie?: (name: string) => Promise<string | undefined>;
    license?: License;
    deviceId?: string;
  } = {},
) {
  const requests: { url: string; init: RequestInit }[] = [];
  const cookieReads: string[] = [];
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const cookies = opts.cookies ?? COOKIE_VALUES;
  const deps = {
    supabaseUrl: SUPABASE_URL,
    supabaseKey: SUPABASE_KEY,
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return (opts.fetch ?? (async () => jsonRes({ version: 1, items: ITEMS })))(url, init);
    }) as unknown as typeof fetch,
    getCookie:
      opts.getCookie ??
      (async (name: string) => {
        cookieReads.push(name);
        return cookies[name];
      }),
    getLicense: async () =>
      (opts.license === undefined
        ? { system: "A", activationToken: "act-token" }
        : opts.license) as any,
    getOrCreateDeviceId: async () => opts.deviceId ?? "device-1",
    setTimer: (fn: () => void, ms: number) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (h: unknown) => {
      (h as { cleared: boolean }).cleared = true;
    },
  };
  return { deps, requests, cookieReads, timers };
}

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const neverSettles = <T>() => new Promise<T>(() => {});

const abortableFetch = () => (_url: string, init: RequestInit) =>
  new Promise<Response>((_res, rej) => {
    init.signal?.addEventListener("abort", () =>
      rej(new DOMException("aborted", "AbortError")),
    );
  });

const run = (deps: ReturnType<typeof makeDeps>["deps"], signal = new AbortController().signal) =>
  executeWingSearch("키워드", signal, deps);

describe("프록시 요청 모양", () => {
  it("POST ${SUPABASE_URL}/functions/v1/product-metrics 에 Supabase 공개 키 헤더 · credentials omit 으로 보낸다", async () => {
    const { deps, requests } = makeDeps();

    await run(deps);

    expect(requests).toHaveLength(1);
    const { url, init } = requests[0];
    expect({ url, method: init.method, credentials: init.credentials, headers: init.headers }).toEqual({
      url: PROXY_URL,
      method: "POST",
      credentials: "omit",
      headers: {
        Authorization: `Bearer ${SUPABASE_KEY}`,
        apikey: SUPABASE_KEY,
        "content-type": "application/json",
      },
    });
  });

  it("본문 키는 정확히 system, activationToken, deviceId, keyword, cookies 이고 값은 저장 라이선스·기기 ID·키워드다", async () => {
    const { deps, requests } = makeDeps();

    await run(deps);

    const body = JSON.parse(String(requests[0].init.body));
    expect(Object.keys(body).sort()).toEqual(
      ["activationToken", "cookies", "deviceId", "keyword", "system"],
    );
    expect(body).toMatchObject({
      system: "A",
      activationToken: "act-token",
      deviceId: "device-1",
      keyword: "키워드",
    });
  });

  it("200자를 넘거나 제어문자가 든 키워드는 프록시 계약에 맞춰 잘라서 보낸다", async () => {
    const { deps, requests } = makeDeps();

    await executeWingSearch(`a\nb${"x".repeat(300)}`, new AbortController().signal, deps);

    const sent = JSON.parse(String(requests[0].init.body)).keyword as string;
    expect(sent.length).toBeLessThanOrEqual(200);
    expect(sent).not.toMatch(/[\x00-\x1F\x7F]/); // eslint-disable-line no-control-regex
  });

  it("키워드가 제어문자뿐이면 프록시를 부르지 않고 실패한다", async () => {
    const { deps, requests } = makeDeps();

    const out = await executeWingSearch("\n\t", new AbortController().signal, deps);

    expect(requests).toHaveLength(0);
    expect(out.kind).toBe("error");
  });

  it.each([
    ["B", "B"],
    ["C", "B"],
    [undefined, "B"],
  ])("저장 라이선스 system 이 %s 이면 본문 system 은 %s 다", async (stored, sent) => {
    const { deps, requests } = makeDeps({
      license: { system: stored as string, activationToken: "act-token" },
    });

    await run(deps);

    expect(JSON.parse(String(requests[0].init.body)).system).toBe(sent);
  });

  it("cookies 키는 계약 cookieNames 와 같고 값은 브라우저 쿠키 값 그대로다", async () => {
    const { deps, requests, cookieReads } = makeDeps();

    await run(deps);

    const body = JSON.parse(String(requests[0].init.body));
    expect(Object.keys(body.cookies).sort()).toEqual([...WING_PROXY_CONTRACT.cookieNames].sort());
    expect(body.cookies).toEqual(COOKIE_VALUES);
    expect([...cookieReads].sort()).toEqual([...WING_PROXY_CONTRACT.cookieNames].sort());
  });

});

describe("프록시를 부르지 않는 로컬 실패", () => {
  it.each(WING_PROXY_CONTRACT.cookieNames.map((name) => [name]))(
    "쿠키 %s 가 없으면 NO_XSRF_TOKEN 이고 프록시를 부르지 않는다",
    async (missing) => {
      const { deps, requests } = makeDeps({
        cookies: { ...COOKIE_VALUES, [missing]: undefined },
      });

      const out = await run(deps);

      expect(out).toEqual({
        kind: "error",
        failure: { ok: false, code: "NO_XSRF_TOKEN", message: LOGIN_MESSAGE, error: LOGIN_MESSAGE },
      });
      expect(requests).toHaveLength(0);
    },
  );

  it("저장 라이선스가 없으면 LICENSE_INVALID 이고 프록시를 부르지 않는다", async () => {
    const { deps, requests } = makeDeps({ license: null });

    const out = await run(deps);

    expect(out).toEqual({
      kind: "error",
      failure: { ok: false, code: "LICENSE_INVALID", message: LICENSE_MESSAGE, error: LICENSE_MESSAGE },
    });
    expect(requests).toHaveLength(0);
  });

  it("기기 ID 가 없으면 LICENSE_INVALID 이고 프록시를 부르지 않는다", async () => {
    const { deps, requests } = makeDeps({ deviceId: "" });

    const out = await run(deps);

    expect(out).toMatchObject({ kind: "error", failure: { code: "LICENSE_INVALID" } });
    expect(requests).toHaveLength(0);
  });

  it("쿠키 읽기가 throw 하면 PRE_MATCHING_SEARCH_FAILED 이고 프록시를 부르지 않는다", async () => {
    const { deps, requests } = makeDeps({
      getCookie: async () => {
        throw new Error("cookies api down");
      },
    });

    const out = await run(deps);

    expect(out).toMatchObject({ kind: "error", failure: { code: "PRE_MATCHING_SEARCH_FAILED" } });
    expect(requests).toHaveLength(0);
  });
});

describe("오류 코드 표 — 프록시 응답 → WingOutcome", () => {
  const generic = { kind: "error", failure: { code: "PRE_MATCHING_SEARCH_FAILED", message: GENERIC_MESSAGE } };

  it.each([
    ["ORIGIN_FORBIDDEN", 403],
    ["INTERNAL_ERROR", 500],
    ["METHOD_NOT_ALLOWED", 405],
    ["PAYLOAD_TOO_LARGE", 413],
    ["REQUEST_TIMEOUT", 408],
    ["INVALID_REQUEST", 400],
    ["UPSTREAM_ERROR", 502],
  ])("%s(%i) → PRE_MATCHING_SEARCH_FAILED", async (code, status) => {
    const { deps } = makeDeps({ fetch: async () => jsonRes({ code }, status) });

    expect(await run(deps)).toMatchObject(generic);
  });

  it("PROXY_DISABLED(503) → PRE_MATCHING_SEARCH_FAILED 「지표 조회가 잠시 중단되었습니다.」", async () => {
    const { deps } = makeDeps({ fetch: async () => jsonRes({ code: "PROXY_DISABLED" }, 503) });

    expect(await run(deps)).toMatchObject({
      kind: "error",
      failure: { code: "PRE_MATCHING_SEARCH_FAILED", message: "지표 조회가 잠시 중단되었습니다." },
    });
  });

  it("LICENSE_INVALID(403) → LICENSE_INVALID 실패", async () => {
    const { deps } = makeDeps({ fetch: async () => jsonRes({ code: "LICENSE_INVALID" }, 403) });

    expect(await run(deps)).toEqual({
      kind: "error",
      failure: { ok: false, code: "LICENSE_INVALID", message: LICENSE_MESSAGE, error: LICENSE_MESSAGE },
    });
  });

  it.each([
    ["PROXY_RATE_LIMITED", 429],
    ["PROXY_BUSY", 429],
    ["UPSTREAM_BLOCKED", 502],
  ])("%s(%i) → blocked", async (code, status) => {
    const { deps } = makeDeps({ fetch: async () => jsonRes({ code }, status) });

    expect(await run(deps)).toEqual({ kind: "blocked" });
  });

  it("SESSION_EXPIRED(502) → NO_XSRF_TOKEN 로그인 안내 + 세션 만료 표시", async () => {
    const { deps } = makeDeps({ fetch: async () => jsonRes({ code: "SESSION_EXPIRED" }, 502) });

    expect(await run(deps)).toEqual({
      kind: "error",
      failure: { ok: false, code: "NO_XSRF_TOKEN", message: LOGIN_MESSAGE, error: LOGIN_MESSAGE },
      sessionExpired: true,
    });
  });

  it("UPSTREAM_TIMEOUT(504) → 시간 초과 실패", async () => {
    const { deps } = makeDeps({ fetch: async () => jsonRes({ code: "UPSTREAM_TIMEOUT" }, 504) });

    expect(await run(deps)).toMatchObject({
      kind: "error",
      failure: { code: "PRE_MATCHING_SEARCH_FAILED", message: TIMEOUT_MESSAGE },
    });
  });

  it("200 { version: 1, items } → ok 이고 items 를 그대로 돌려준다", async () => {
    const { deps } = makeDeps();

    expect(await run(deps)).toEqual({ kind: "ok", data: { items: ITEMS } });
  });

  it("200 { version: 2 } → PRE_MATCHING_SEARCH_FAILED 「익스텐션을 업데이트해 주세요.」", async () => {
    const { deps } = makeDeps({ fetch: async () => jsonRes({ version: 2, items: ITEMS }) });

    expect(await run(deps)).toMatchObject({
      kind: "error",
      failure: { code: "PRE_MATCHING_SEARCH_FAILED", message: "익스텐션을 업데이트해 주세요." },
    });
  });

  it("200 { version: 1 } 인데 items 가 배열이 아니면 PRE_MATCHING_SEARCH_FAILED", async () => {
    const { deps } = makeDeps({ fetch: async () => jsonRes({ version: 1, items: null }) });

    expect(await run(deps)).toMatchObject(generic);
  });

  it.each([
    ["게이트웨이 546", () => jsonRes({ code: "BOOT_ERROR", message: "boot" }, 546)],
    ["code 없는 JSON", () => jsonRes({ message: "oops" }, 500)],
    ["비JSON 본문", () => new Response("<html>bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } })],
    ["200 비JSON 본문", () => new Response("not json", { status: 200 })],
    ["200 code 없는 JSON", () => jsonRes({ hello: 1 })],
    ["계약에 없는 code", () => jsonRes({ code: "SOMETHING_NEW" }, 502)],
  ])("계약 밖 응답(%s) → PRE_MATCHING_SEARCH_FAILED", async (_label, make) => {
    const { deps } = makeDeps({ fetch: async () => make() });

    expect(await run(deps)).toMatchObject(generic);
  });

  it("fetch 예외는 로그인 안내(NO_XSRF_TOKEN)가 아니라 PRE_MATCHING_SEARCH_FAILED 다", async () => {
    const { deps } = makeDeps({
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });

    expect(await run(deps)).toMatchObject(generic);
  });

  it("어떤 응답이어도 한 번 호출에 fetch 는 1번이다(재시도는 큐가 정한다)", async () => {
    const { deps, requests } = makeDeps({ fetch: async () => jsonRes({ code: "UPSTREAM_ERROR" }, 502) });

    await run(deps);

    expect(requests).toHaveLength(1);
  });
});

describe("20초 실행 마감과 signal", () => {
  const TIMEOUT = { kind: "error", failure: { code: "PRE_MATCHING_SEARCH_FAILED", message: TIMEOUT_MESSAGE } };

  it("이미 abort 된 signal 이면 fetch 를 부르지 않고 시간 초과 실패다", async () => {
    const { deps, requests } = makeDeps();
    const ac = new AbortController();
    ac.abort();

    expect(await run(deps, ac.signal)).toMatchObject(TIMEOUT);
    expect(requests).toHaveLength(0);
  });

  it("실행 중 큐 signal 이 abort 되면 fetch 를 끊고 시간 초과 실패다", async () => {
    const { deps, requests } = makeDeps({ fetch: abortableFetch() });
    const ac = new AbortController();

    const p = run(deps, ac.signal);
    await new Promise((r) => setTimeout(r, 0));
    ac.abort();

    expect(await p).toMatchObject(TIMEOUT);
    expect(requests[0].init.signal?.aborted).toBe(true);
  });

  it("fetch 가 끝나지 않으면 20초 마감에 abort 하고 시간 초과 실패다", async () => {
    const { deps, timers, requests } = makeDeps({ fetch: abortableFetch() });

    const p = run(deps);
    await new Promise((r) => setTimeout(r, 0));
    expect(timers[0].ms).toBe(20_000);
    timers[0].fn();

    expect(await p).toMatchObject(TIMEOUT);
    expect(requests[0].init.signal?.aborted).toBe(true);
  });

  it("본문 읽기가 끝나지 않으면 시간 초과 실패다", async () => {
    const { deps, timers } = makeDeps({
      fetch: async () =>
        ({
          status: 200,
          ok: true,
          headers: new Headers({ "content-type": "application/json" }),
          text: () => neverSettles<string>(),
          body: null,
        }) as unknown as Response,
    });

    const p = run(deps);
    await new Promise((r) => setTimeout(r, 0));
    timers[0].fn();

    expect(await p).toMatchObject(TIMEOUT);
  });

  it("정상 종료하면 마감 타이머를 해제한다", async () => {
    const { deps, timers } = makeDeps();

    await run(deps);

    expect(timers[0].cleared).toBe(true);
  });

  it("쿠키 없음으로 끝나도 마감 타이머를 해제한다", async () => {
    const { deps, timers } = makeDeps({ cookies: {} });

    await run(deps);

    expect(timers[0].cleared).toBe(true);
  });
});
