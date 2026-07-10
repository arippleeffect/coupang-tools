import type { LicenseInfo, LicenseStatus, LicenseSystem } from "@/types";

const LICENSE_STORAGE_KEY = "ct_license";

/**
 * 저장된 라이선스 원본을 현재 스키마(LicenseInfo)로 정규화하는 순수함수
 *
 * 옛 스키마 하위호환 shim: 과거 유저 저장분은 `system` 필드가 없고
 * System A는 `{ email }`, System B는 `{ lmsLoginId }` 형태였다. `system` 을
 * 채워주지 않으면 background 라우팅이 오분기하여 기존 email 유저가 강제
 * 로그아웃된다. 읽기 시점에만 정규화하며 재저장하지 않는다.
 *
 * @param raw - storage 원본 값 (스키마 미상)
 * @returns 정규화된 라이선스 정보 또는 null(유효하지 않음)
 */
export function normalizeLicense(raw: unknown): LicenseInfo | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const source = raw as Record<string, unknown>;

  const identifier =
    (typeof source.identifier === "string" && source.identifier) ||
    (typeof source.email === "string" && source.email) ||
    (typeof source.lmsLoginId === "string" && source.lmsLoginId) ||
    "";

  const activationToken =
    typeof source.activationToken === "string" ? source.activationToken : "";

  if (!identifier || !activationToken) {
    return null;
  }

  let system: LicenseSystem;
  if (source.system === "A" || source.system === "B") {
    system = source.system;
  } else if (typeof source.email === "string") {
    system = "A";
  } else if (typeof source.lmsLoginId === "string") {
    system = "B";
  } else {
    system = identifier.includes("@") ? "A" : "B";
  }

  const status = (source.status as LicenseStatus) ?? "ACTIVE";

  const normalized: LicenseInfo = {
    identifier,
    system,
    activationToken,
    status,
  };

  if (typeof source.activatedAt === "string") {
    normalized.activatedAt = source.activatedAt;
  }

  return normalized;
}

/**
 * 라이선스 정보 저장
 * @param license - 저장할 라이선스 정보
 */
export async function saveLicense(license: LicenseInfo): Promise<void> {
  await browser.storage.local.set({
    [LICENSE_STORAGE_KEY]: license,
  });
}

/**
 * 저장된 라이선스 정보 조회
 * @returns 라이선스 정보 또는 null
 */
export async function getLicense(): Promise<LicenseInfo | null> {
  const result = await browser.storage.local.get(LICENSE_STORAGE_KEY);
  return normalizeLicense(result[LICENSE_STORAGE_KEY]);
}

/**
 * 저장된 라이선스 정보 삭제
 */
export async function removeLicense(): Promise<void> {
  await browser.storage.local.remove(LICENSE_STORAGE_KEY);
}

/**
 * 라이선스 유효성 확인
 * 라이선스 존재 여부 및 활성 상태 검증
 * @returns 라이선스 유효 여부
 */
export async function isLicenseValid(): Promise<boolean> {
  const license = await getLicense();

  if (!license) {
    return false;
  }

  if (license.status !== "ACTIVE") {
    return false;
  }

  return true;
}
