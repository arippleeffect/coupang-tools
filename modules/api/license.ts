import type {
  LicenseActivateRequest,
  LicenseActivateResponse,
  LicenseDeactivateRequest,
  LicenseDeactivateResponse,
  LicenseInfo,
} from "@/types";

const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY;
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;

/**
 * 입력값으로 라이선스 시스템 판별 순수함수
 * - `@` 포함 → System A(이메일)
 * - `@` 없음 → System B(아이디)
 * @param input - 판별할 식별자 문자열
 * @returns "A" | "B"
 */
export function detectSystem(input: string): "A" | "B" {
  return input.includes("@") ? "A" : "B";
}

/**
 * 식별자(이메일 또는 아이디) 검증 순수함수
 * - trim 후 빈 값이면 거부
 * - System B(아이디)는 64자 초과 시 거부
 * - System A(이메일)는 254자 초과 시 거부 (그 외 형식은 서버가 검증)
 * @param input - 검증할 식별자 문자열
 * @returns 검증 통과 여부와 실패 시 메시지
 */
export function validateIdentifier(input: string): { ok: boolean; message?: string } {
  const t = input.trim();
  if (!t) {
    return { ok: false, message: "이메일 또는 아이디를 입력해주세요." };
  }
  if (detectSystem(t) === "A") {
    if (t.length > 254) {
      return { ok: false, message: "이메일이 너무 깁니다." };
    }
  } else if (t.length > 64) {
    return { ok: false, message: "아이디가 너무 깁니다." };
  }
  return { ok: true };
}

/**
 * 라이선스 활성화
 * @param request - 아이디, 라이선스 키, deviceId를 포함하는 활성화 요청
 * @returns 활성화 결과 및 라이선스 정보
 */
export async function activateLicense(
  request: LicenseActivateRequest,
): Promise<LicenseActivateResponse> {
  const { identifier, licenseKey, deviceId, confirm: confirmed } = request;

  const validation = validateIdentifier(identifier);
  if (!validation.ok) {
    return {
      ok: false,
      message: validation.message,
      error: "INVALID_LOGIN_ID",
    };
  }

  const system = detectSystem(identifier);
  const activateEndpoint =
    system === "A" ? "activate-license" : "student-license-activate";
  const identifierBody =
    system === "A" ? { email: identifier } : { lmsLoginId: identifier };

  try {
    const response = await fetch(
      `${SUPABASE_URL}/functions/v1/${activateEndpoint}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${SUPABASE_KEY}`,
          apikey: SUPABASE_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...identifierBody,
          licenseKey,
          deviceId,
          ...(confirmed && { confirm: true }),
        }),
      },
    );

    if (!response.ok) {
      let errorMessage = "라이선스 활성화 요청 실패";
      let errorCode = "REQUEST_FAILED";

      try {
        const errorContentType = response.headers.get('content-type');
        if (errorContentType && !errorContentType.includes('application/json')) {
          throw new Error('Non-JSON response');
        }
        const errorData = await response.json();

        if (response.status === 404) {
          errorMessage =
            errorData.message ||
            "라이선스를 찾을 수 없습니다. 아이디와 라이선스 키를 확인해주세요.";
          errorCode = "LICENSE_NOT_FOUND";
        } else if (response.status === 403) {
          errorMessage =
            errorData.message ||
            "라이선스가 일시 중지되었습니다. 고객센터에 문의해주세요.";
          errorCode = errorData.error || "LICENSE_SUSPENDED";
        } else if (response.status === 400) {
          errorMessage = errorData.message || "라이선스 업데이트에 실패했습니다.";
          errorCode = "UPDATE_FAILED";
        } else {
          errorMessage = errorData.message || errorMessage;
        }

        console.error("[License API] Error details:", errorData);
      } catch (parseError) {
        console.error(
          "[License API] Failed to parse error response:",
          parseError,
        );
      }

      return {
        ok: false,
        message: errorMessage,
        error: errorCode,
      };
    }

    const contentType = response.headers.get('content-type');
    if (contentType && !contentType.includes('application/json')) {
      return {
        ok: false,
        message: "서버 응답 오류가 발생했습니다",
        error: "INVALID_RESPONSE",
      };
    }

    let data: {
      success: boolean;
      error?: string;
      message?: string;
      activation_token?: string;
      deviceChangeCount?: number;
      maxAllowed?: number;
      warning?: {
        type: string;
        message: string;
        deviceChangeCount: number;
        maxAllowed: number;
      };
    };
    try {
      data = await response.json();
    } catch {
      return {
        ok: false,
        message: "서버 응답 오류가 발생했습니다",
        error: "INVALID_RESPONSE",
      };
    }

    // 기기 변경 확인 필요
    if (!data.success && data.error === "DEVICE_CHANGE_CONFIRM") {
      return {
        ok: false,
        error: "DEVICE_CHANGE_CONFIRM",
        message: "다른 기기에서 이미 활성화되어 있습니다. 현재 기기로 변경하시겠습니까? 비정상적인 기기 변경이 반복될 경우 라이선스가 영구 정지될 수 있습니다.",
        deviceChangeCount: data.deviceChangeCount,
        maxAllowed: data.maxAllowed,
      };
    }

    if (!data.success || !data.activation_token) {
      return {
        ok: false,
        message:
          "유효하지 않은 라이선스 키입니다. 아이디와 라이선스 키를 확인해주세요.",
        error: "INVALID_LICENSE",
      };
    }

    const licenseInfo: LicenseInfo = {
      identifier,
      system,
      activationToken: data.activation_token,
      status: "ACTIVE",
      activatedAt: new Date().toISOString(),
    };

    return {
      ok: true,
      license: licenseInfo,
      message: "라이선스가 성공적으로 활성화되었습니다.",
      warning: data.warning
        ? { ...data.warning, message: "기기가 변경되었습니다. 다음부터는 기존 기기에서 먼저 라이선스를 비활성화한 후 새 기기에서 활성화해 주세요." }
        : undefined,
    };
  } catch (fetchError) {
    console.error("[License API] Network error:", fetchError);
    return {
      ok: false,
      message: "네트워크 오류가 발생했습니다. 인터넷 연결을 확인해주세요.",
      error: "NETWORK_ERROR",
    };
  }
}

/**
 * 라이선스 비활성화 (서버에 실제 요청)
 * @param request - activationToken과 deviceId를 포함하는 비활성화 요청
 * @returns 비활성화 결과
 */
export async function deactivateLicense(
  request: LicenseDeactivateRequest,
): Promise<LicenseDeactivateResponse> {
  const deactivateEndpoint =
    request.system === "A" ? "deactivate-license" : "student-license-deactivate";

  try {
    const response = await fetch(
      `${SUPABASE_URL}/functions/v1/${deactivateEndpoint}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${SUPABASE_KEY}`,
          apikey: SUPABASE_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          activationToken: request.activationToken,
          deviceId: request.deviceId,
        }),
      },
    );

    if (!response.ok) {
      let errorMessage = "라이선스 비활성화에 실패했습니다.";
      try {
        const errorContentType = response.headers.get('content-type');
        if (errorContentType && !errorContentType.includes('application/json')) {
          throw new Error('Non-JSON response');
        }
        const errorData = await response.json();
        errorMessage = errorData.message || errorMessage;
      } catch {
        // ignore parse error
      }
      return { ok: false, message: errorMessage, error: "DEACTIVATE_FAILED" };
    }

    const deactivateContentType = response.headers.get('content-type');
    if (deactivateContentType && !deactivateContentType.includes('application/json')) {
      return { ok: false, message: "서버 응답 오류가 발생했습니다", error: "INVALID_RESPONSE" };
    }

    let data: any;
    try {
      data = await response.json();
    } catch {
      return { ok: false, message: "서버 응답 오류가 발생했습니다", error: "INVALID_RESPONSE" };
    }
    return {
      ok: true,
      message: data.message || "라이선스가 비활성화되었습니다.",
    };
  } catch (error) {
    console.error("[License API] Deactivate network error:", error);
    return {
      ok: false,
      message: "네트워크 오류가 발생했습니다.",
      error: "NETWORK_ERROR",
    };
  }
}
