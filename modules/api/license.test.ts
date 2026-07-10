import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  activateLicense,
  deactivateLicense,
  detectSystem,
  validateIdentifier,
} from "./license";

describe("시스템 라우팅 판별", () => {
  it("이메일 형식(@ 포함)은 System A로 판별한다", () => {
    expect(detectSystem("a@b.com")).toBe("A");
  });

  it("아이디 형식(@ 없음)은 System B로 판별한다", () => {
    expect(detectSystem("kakao_4709881669")).toBe("B");
  });
});

describe("식별자 검증", () => {
  it("빈 문자열은 거부한다", () => {
    const result = validateIdentifier("");
    expect(result.ok).toBe(false);
    expect(result.message).toBeTruthy();
  });

  it("공백만 있는 문자열은 거부한다", () => {
    const result = validateIdentifier("   ");
    expect(result.ok).toBe(false);
    expect(result.message).toBeTruthy();
  });

  it("65자 아이디(@ 없음)는 거부한다", () => {
    const result = validateIdentifier("a".repeat(65));
    expect(result.ok).toBe(false);
    expect(result.message).toBeTruthy();
  });

  it("이메일 형식은 통과한다", () => {
    const result = validateIdentifier("a@b.com");
    expect(result.ok).toBe(true);
  });

  it("정상 아이디는 통과한다", () => {
    const result = validateIdentifier("kakao_4709881669");
    expect(result.ok).toBe(true);
  });
});

// fetch 는 우리 통제 밖 외부(비관리) 의존성 → 요청 경계만 대역화하고
// 생성된 요청(URL·body) 내용만 단언한다 (호출 횟수/순서 단언 금지).
function jsonOkResponse(body: Record<string, unknown>) {
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? "application/json" : null,
    },
    json: async () => body,
  };
}

const mockFetch = vi.fn();

describe("라이선스 활성화 요청 라우팅", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(
      jsonOkResponse({ success: true, activation_token: "tok" }),
    );
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("이메일 식별자는 activate-license 엔드포인트에 email 본문으로 요청한다", async () => {
    await activateLicense({ identifier: "a@b.com", licenseKey: "k", deviceId: "d" });

    const [url, init] = mockFetch.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toContain("/activate-license");
    expect(body.email).toBe("a@b.com");
    expect(body.lmsLoginId).toBeUndefined();
  });

  it("아이디 식별자는 student-license-activate 엔드포인트에 lmsLoginId 본문으로 요청한다", async () => {
    await activateLicense({
      identifier: "kakao_4709881669",
      licenseKey: "k",
      deviceId: "d",
    });

    const [url, init] = mockFetch.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toContain("/student-license-activate");
    expect(body.lmsLoginId).toBe("kakao_4709881669");
    expect(body.email).toBeUndefined();
  });
});

describe("라이선스 비활성화 요청 라우팅", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(jsonOkResponse({ success: true, message: "ok" }));
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("System A는 deactivate-license 엔드포인트에 activationToken·deviceId 본문으로 요청한다", async () => {
    await deactivateLicense({ activationToken: "tok", deviceId: "d", system: "A" });

    const [url, init] = mockFetch.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toContain("/deactivate-license");
    expect(body).toEqual({ activationToken: "tok", deviceId: "d" });
  });

  it("System B는 student-license-deactivate 엔드포인트에 activationToken·deviceId 본문으로 요청한다", async () => {
    await deactivateLicense({ activationToken: "tok", deviceId: "d", system: "B" });

    const [url, init] = mockFetch.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toContain("/student-license-deactivate");
    expect(body).toEqual({ activationToken: "tok", deviceId: "d" });
  });
});
