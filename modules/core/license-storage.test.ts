import { describe, it, expect } from "vitest";
import { normalizeLicense } from "./license-storage";

describe("저장 라이선스 정규화 (하위호환 shim)", () => {
  it("legacy email 스키마는 identifier와 System A로 정규화한다", () => {
    const raw = { email: "a@b.com", activationToken: "t", status: "ACTIVE" };

    const result = normalizeLicense(raw);

    expect(result).toEqual({
      identifier: "a@b.com",
      system: "A",
      activationToken: "t",
      status: "ACTIVE",
    });
  });

  it("legacy lmsLoginId 스키마는 identifier와 System B로 정규화한다", () => {
    const raw = { lmsLoginId: "kakao_1", activationToken: "t", status: "ACTIVE" };

    const result = normalizeLicense(raw);

    expect(result).toEqual({
      identifier: "kakao_1",
      system: "B",
      activationToken: "t",
      status: "ACTIVE",
    });
  });

  it("신규 스키마는 그대로 보존한다", () => {
    const raw = {
      identifier: "kakao_1",
      system: "B",
      activationToken: "t",
      status: "ACTIVE",
    };

    const result = normalizeLicense(raw);

    expect(result).toEqual({
      identifier: "kakao_1",
      system: "B",
      activationToken: "t",
      status: "ACTIVE",
    });
  });

  it("system 없이 이메일 identifier만 있으면 @ 추론으로 System A가 된다", () => {
    const raw = { identifier: "a@b.com", activationToken: "t", status: "ACTIVE" };

    const result = normalizeLicense(raw);

    expect(result).toEqual({
      identifier: "a@b.com",
      system: "A",
      activationToken: "t",
      status: "ACTIVE",
    });
  });

  it("activationToken 이 없으면 null 을 반환한다", () => {
    const result = normalizeLicense({ email: "a@b.com", status: "ACTIVE" });

    expect(result).toBeNull();
  });

  it("null 입력은 null 을 반환한다", () => {
    const result = normalizeLicense(null);

    expect(result).toBeNull();
  });

  it("빈 객체는 null 을 반환한다", () => {
    const result = normalizeLicense({});

    expect(result).toBeNull();
  });
});
