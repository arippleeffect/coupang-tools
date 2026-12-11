import { describe, it, expect } from "vitest";
import {
  buildViewMetricsMessage,
  createExecutorCallbacks,
  fingerprint,
  readSessionFingerprint,
  registerBackgroundListeners,
} from "./background-listeners";
import { createWingQueue } from "./wing-queue";
import { createWingExecutor } from "./wing-executor";
import { WING_PROXY_CONTRACT } from "./wing-proxy-contract";
import { wingFailure, WING_MESSAGES, type QueueResult, type WingOutcome } from "./wing-queue-types";
import { MESSAGE_TYPE } from "@/types";

const DATA = { items: [{ pid: 1, iid: 1 }] };
const OK: WingOutcome = { kind: "ok", data: DATA };
const LICENSE_INVALID: WingOutcome = {
  kind: "error",
  failure: wingFailure("LICENSE_INVALID", WING_MESSAGES.LICENSE_INVALID),
};
const SESSION_EXPIRED: WingOutcome = {
  kind: "error",
  failure: wingFailure("NO_XSRF_TOKEN", WING_MESSAGES.NO_XSRF_TOKEN),
  sessionExpired: true,
};

/** 브라우저 이벤트(비관리 의존성) 대역 */
function fakeEvent<A extends unknown[]>() {
  const fns: Array<(...args: A) => unknown> = [];
  return {
    addListener: (fn: (...args: A) => unknown) => void fns.push(fn),
    fire: async (...args: A) => {
      for (const fn of fns) await fn(...args);
    },
  };
}

type CookieChange = { removed: boolean; cookie: { name: string; domain: string }; cause: string };
type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;

/**
 * 실제 큐 · 실행기(래치)에 리스너를 붙인다. 프록시 검색 · 지문 읽기 · 브라우저 이벤트만 대역이다.
 */
function setup(script: WingOutcome[] = []) {
  const cookies = fakeEvent<[CookieChange]>();
  const storage = fakeEvent<[StorageChanges, string]>();
  const state = { tokenFp: "token-a" as string | undefined, sessionFp: "session-a" as string | undefined };
  const searches: string[] = [];
  const menus = { rebuilt: 0 };
  const executor = createWingExecutor({
    budget: { take: () => {}, drain: () => {} },
    search: async (key) => {
      searches.push(key);
      return script.shift() ?? OK;
    },
    getTokenFingerprint: async () => state.tokenFp,
    getSessionFingerprint: async () => state.sessionFp,
    onLicenseBlocked: () => {},
    onSessionExpired: () => {},
    now: () => 0,
  });
  const queue = createWingQueue({
    execute: executor,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    sendIntervalMs: 0,
  });
  registerBackgroundListeners({
    cookies: { onChanged: cookies },
    storage: { onChanged: storage },
    queue,
    executor,
    getSessionFingerprint: async () => state.sessionFp,
    onLicenseChanged: () => {
      menus.rebuilt += 1;
    },
  });
  let seq = 0;
  const request = (keyword: string) =>
    new Promise<QueueResult>((resolve) => {
      seq += 1;
      queue.enqueue("tab", `r${seq}`, keyword, { onSettle: resolve });
    });
  return { cookies, storage, state, searches, menus, request };
}

const wingCookie = (name: string, removed = false): CookieChange => ({
  removed,
  cookie: { name, domain: ".coupang.com" },
  cause: "explicit",
});

describe("쿠팡윙 세션 쿠키가 바뀔 때", () => {
  it.each(
    WING_PROXY_CONTRACT.cookieNames.flatMap((name) => [
      [name, "생성 · 변경", false],
      [name, "삭제", true],
    ]),
  )("계약 쿠키 %s 가 %s 되면 보관 결과를 버려 같은 키워드를 다시 조회한다", async (name, _label, removed) => {
    const { cookies, state, searches, request } = setup();
    await request("k");
    state.sessionFp = removed ? undefined : "session-b";
    await cookies.fire(wingCookie(name as string, removed as boolean));

    await request("k");

    expect(searches).toEqual(["k", "k"]);
  });

  it.each([
    ["계약 밖 이름", { name: "other", domain: ".coupang.com" }],
    ["계약에서 뺀 XSRF-TOKEN", { name: "XSRF-TOKEN", domain: ".coupang.com" }],
    ["다른 도메인", { name: "sxSessionId", domain: "example.com" }],
  ])("%s 쿠키가 바뀌면 보관 결과를 그대로 쓴다", async (_label, cookie) => {
    const { cookies, state, searches, request } = setup();
    await request("k");
    // 세션 지문이 달라진 상태여야 이름 · 도메인 필터를 지웠을 때 리스너가 세대를 바꿔 테스트가 깨진다.
    state.sessionFp = "session-b";
    await cookies.fire({ removed: false, cookie, cause: "explicit" });

    await request("k");

    expect(searches).toEqual(["k"]);
  });

  it("서버가 같은 값으로 쿠키를 다시 써도(덮어쓰기 삭제 + 추가) 보관 결과를 그대로 쓴다", async () => {
    const { cookies, state, searches, request } = setup();
    await request("k");
    // 삭제 반쪽 시점에는 쿠키가 잠시 없어 지문이 undefined 다. overwrite 건너뛰기를 지우면 여기서 세대가 바뀐다.
    state.sessionFp = undefined;
    await cookies.fire({ removed: true, cookie: { name: "sxSessionId", domain: ".coupang.com" }, cause: "overwrite" });
    state.sessionFp = "session-a";
    await cookies.fire(wingCookie("sxSessionId"));

    await request("k");

    expect(searches).toEqual(["k"]);
  });

  it("세션 값이 그대로인 쿠키 이벤트는 진행 중인 요청을 끊지 않는다", async () => {
    let release: (o: WingOutcome) => void = () => {};
    const cookies = fakeEvent<[CookieChange]>();
    const executor = createWingExecutor({
      budget: { take: () => {}, drain: () => {} },
      search: () => new Promise<WingOutcome>((r) => (release = r)),
      getTokenFingerprint: async () => "token-a",
      getSessionFingerprint: async () => "session-a",
      onLicenseBlocked: () => {},
      onSessionExpired: () => {},
      now: () => 0,
    });
    const queue = createWingQueue({
      execute: executor,
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      sendIntervalMs: 0,
    });
    registerBackgroundListeners({
      cookies: { onChanged: cookies },
      storage: { onChanged: fakeEvent<[StorageChanges, string]>() },
      queue,
      executor,
      getSessionFingerprint: async () => "session-a",
      onLicenseChanged: () => {},
    });
    const pending = new Promise<QueueResult>((resolve) => queue.enqueue("tab", "r1", "k", { onSettle: resolve }));
    await new Promise((r) => setTimeout(r, 0));
    await cookies.fire(wingCookie("sxSessionId"));
    release(OK);

    expect(await pending).toEqual({ ok: true, data: DATA });
  });

  it("세션 만료로 래치가 걸린 뒤 세션 쿠키가 바뀌면 다음 요청은 검색을 보낸다", async () => {
    const { cookies, state, searches, request } = setup([SESSION_EXPIRED]);
    await request("a");
    state.sessionFp = "session-b";
    await cookies.fire(wingCookie("sxSessionId"));
    // 요청 시점의 지문은 래치와 같아져도, 리스너가 이미 래치를 풀었으므로 검색이 나간다.
    state.sessionFp = "session-a";

    const result = await request("b");

    expect({ result, searches }).toEqual({ result: { ok: true, data: DATA }, searches: ["a", "b"] });
  });
});

describe("저장된 라이선스(ct_license)가 바뀔 때", () => {
  const LICENSE = { identifier: "a@b.c", system: "A", activationToken: "t", status: "ACTIVE" };

  it.each([
    ["생성", { newValue: LICENSE }],
    ["교체", { oldValue: LICENSE, newValue: { ...LICENSE, activationToken: "t2" } }],
    ["삭제", { oldValue: LICENSE }],
  ])("%s 되면 보관 결과를 버리고 메뉴를 다시 만든다", async (_label, change) => {
    const { storage, searches, menus, request } = setup();
    await request("k");
    await storage.fire({ ct_license: change }, "local");

    await request("k");

    expect({ searches, rebuilt: menus.rebuilt }).toEqual({ searches: ["k", "k"], rebuilt: 1 });
  });

  it("교체되면 같은 토큰 지문이어도 라이선스 래치가 풀린다", async () => {
    const { storage, searches, request } = setup([LICENSE_INVALID]);
    await request("a");
    await storage.fire({ ct_license: { oldValue: LICENSE, newValue: LICENSE } }, "local");

    await request("b");

    expect(searches).toEqual(["a", "b"]);
  });

  it("삭제되면 라이선스 래치는 그대로다", async () => {
    const { storage, state, searches, request } = setup([LICENSE_INVALID]);
    await request("a");
    state.tokenFp = undefined;
    await storage.fire({ ct_license: { oldValue: LICENSE } }, "local");

    const result = await request("b");

    expect({ result, searches }).toMatchObject({
      result: { ok: false, code: "LICENSE_INVALID" },
      searches: ["a"],
    });
  });

  it.each([
    ["다른 키", { other: { newValue: 1 } }, "local"],
    ["다른 저장 영역", { ct_license: { newValue: LICENSE } }, "sync"],
  ])("%s 의 변경은 보관 결과 · 메뉴를 건드리지 않는다", async (_label, changes, area) => {
    const { storage, searches, menus, request } = setup();
    await request("k");
    await storage.fire(changes as StorageChanges, area);

    await request("k");

    expect({ searches, rebuilt: menus.rebuilt }).toEqual({ searches: ["k"], rebuilt: 0 });
  });
});

describe("목록 지표보기 메시지", () => {
  const COOKIES: Record<string, string> = Object.fromEntries(
    WING_PROXY_CONTRACT.cookieNames.map((name) => [name, `secret-${name}`]),
  );

  it("계약 쿠키가 모두 있으면 hasSession: true 만 보내고 쿠키 값은 싣지 않는다", async () => {
    const message = await buildViewMetricsMessage(7, async (name) => COOKIES[name]);

    expect(message).toEqual({ type: MESSAGE_TYPE.VIEW_PRODUCT_METRICS, tab: 7, hasSession: true });
  });

  it.each(WING_PROXY_CONTRACT.cookieNames.map((name) => [name]))(
    "쿠키 %s 가 없으면 hasSession: false 다",
    async (missing) => {
      const message = await buildViewMetricsMessage(7, async (name) =>
        name === missing ? undefined : COOKIES[name],
      );

      expect(message).toEqual({ type: MESSAGE_TYPE.VIEW_PRODUCT_METRICS, tab: 7, hasSession: false });
    },
  );
});

describe("래치 지문", () => {
  it("값의 SHA-256 앞 16자다", async () => {
    const result = await fingerprint("abc");

    expect(result).toBe("ba7816bf8f01cfea");
  });

  it("값이 없으면 undefined 다", async () => {
    const result = await fingerprint(undefined);

    expect(result).toBeUndefined();
  });

  it("세션 지문은 계약 쿠키가 하나라도 없으면 undefined 다", async () => {
    const result = await readSessionFingerprint(async (name) =>
      name === WING_PROXY_CONTRACT.cookieNames[0] ? undefined : "v",
    );

    expect(result).toBeUndefined();
  });

  it("세션 지문은 계약 쿠키 값이 바뀌면 달라진다", async () => {
    const before = await readSessionFingerprint(async () => "v1");

    const after = await readSessionFingerprint(async () => "v2");

    expect(after).not.toBe(before);
  });
});

describe("실행기 래치 콜백 배선", () => {
  /** 실제 큐 · 실행기에 배선 콜백을 잇는다. 프록시 검색 · 지문 · 검증 캐시만 대역이다. */
  function wire(script: WingOutcome[]) {
    const state = { sessionFp: "session-a" };
    const searches: string[] = [];
    const validation = { invalidated: 0 };
    let queueRef: ReturnType<typeof createWingQueue> | undefined;
    const callbacks = createExecutorCallbacks({
      queue: { clearCache: () => queueRef?.clearCache() },
      invalidateValidationCache: () => {
        validation.invalidated += 1;
      },
    });
    const executor = createWingExecutor({
      budget: { take: () => {}, drain: () => {} },
      search: async (key) => {
        searches.push(key);
        return script.shift() ?? OK;
      },
      getTokenFingerprint: async () => "token-a",
      getSessionFingerprint: async () => state.sessionFp,
      ...callbacks,
      now: () => 0,
    });
    const queue = createWingQueue({
      execute: executor,
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      sendIntervalMs: 0,
    });
    queueRef = queue;
    let seq = 0;
    const request = (keyword: string) =>
      new Promise<QueueResult>((resolve) => {
        seq += 1;
        queue.enqueue("tab", `r${seq}`, keyword, { onSettle: resolve });
      });
    return { request, searches, validation, state };
  }

  it("라이선스 실패가 나면 그 요청과 뒤에 대기하던 요청이 모두 CANCELLED 가 아니라 LICENSE_INVALID 를 받는다", async () => {
    const { request, searches } = wire([LICENSE_INVALID]);

    const results = await Promise.all([request("a"), request("b")]);

    expect({ codes: results.map((r) => (r as { code?: string }).code), searches }).toEqual({
      codes: ["LICENSE_INVALID", "LICENSE_INVALID"],
      searches: ["a"],
    });
  });

  it("라이선스 실패가 나면 검증 캐시를 한 번 비운다", async () => {
    const { request, validation } = wire([LICENSE_INVALID]);

    await Promise.all([request("a"), request("b")]);

    expect(validation.invalidated).toBe(1);
  });

  it("세션 만료가 나면 그 요청은 로그인 안내를 받고, 보관한 성공 결과는 버려진다", async () => {
    const { request, searches, state } = wire([OK, SESSION_EXPIRED]);
    await request("k");
    const expired = await request("s");
    state.sessionFp = "session-b";

    await request("k");

    expect({ code: (expired as { code?: string }).code, searches }).toEqual({
      code: "NO_XSRF_TOKEN",
      searches: ["k", "s", "k"],
    });
  });
});
