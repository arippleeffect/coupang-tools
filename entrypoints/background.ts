import {
  MESSAGE_TYPE,
  LicenseActivateResponse,
  LicenseInfo,
  LicenseCheckResult,
} from "@/types";
import {
  isLicenseValid,
  getLicense,
  removeLicense,
  saveLicense,
} from "@/modules/core/license-storage";
import { activateLicense, deactivateLicense } from "@/modules/api/license";
import { getOrCreateDeviceId } from "@/modules/core/device-id";
import { createWingQueue } from "@/modules/core/wing-queue";
import { createWingQueueHost } from "@/modules/core/wing-queue-port";
import { executeWingSearch } from "@/modules/api/wing-search";
import {
  WING_BUDGET_SEND_INTERVAL_MS,
  WING_SESSION_COOLDOWN_MS,
  WING_SESSION_LIMIT,
  WING_SESSION_WINDOW_MS,
} from "@/modules/core/wing-queue-config";
import { createSessionBudget } from "@/modules/core/session-budget";
import { createWingExecutor } from "@/modules/core/wing-executor";
import { SUPABASE_KEY, SUPABASE_URL } from "@/modules/core/supabase-config";
import {
  buildViewMetricsMessage,
  createExecutorCallbacks,
  fingerprint,
  readSessionFingerprint,
  registerBackgroundListeners,
} from "@/modules/core/background-listeners";

/** 쿠팡윙 쿠키 값 읽기. 값은 background 안에서만 쓰고 content script 로 보내지 않는다. */
const getWingCookie = async (name: string) =>
  (await browser.cookies.get({ name, url: "https://wing.coupang.com" }))?.value;

// 동일 페이지 내 반복 호출 방지용 짧은 캐시 (30초)
const VALIDATION_CACHE_TTL = 30_000;
let lastValidation: { result: LicenseCheckResult; timestamp: number } | null = null;

function invalidateValidationCache() {
  lastValidation = null;
}

/**
 * 라이선스 검증 API 호출
 */
async function callValidationAPI(license: LicenseInfo): Promise<LicenseCheckResult> {
  try {
    const deviceId = await getOrCreateDeviceId();

    const checkEndpoint =
      license.system === "A" ? "license-check" : "student-license-check";

    const response = await fetch(`${SUPABASE_URL}/functions/v1/${checkEndpoint}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SUPABASE_KEY}`,
        apikey: SUPABASE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        activationToken: license.activationToken,
        deviceId,
      }),
    });

    const contentType = response.headers.get('content-type');
    if (contentType && !contentType.includes('application/json')) {
      return { valid: false, reason: "INTERNAL_ERROR", message: "서버 응답 오류" };
    }

    try {
      const data: LicenseCheckResult = await response.json();
      return data;
    } catch {
      return { valid: false, reason: "INTERNAL_ERROR", message: "서버 응답 오류" };
    }
  } catch (error) {
    console.error("[License Validator] API error:", error);
    return { valid: false, reason: "INTERNAL_ERROR", message: "네트워크 오류" };
  }
}

/**
 * 라이선스 검증 (30초 캐시로 동일 페이지 내 반복 호출 방지)
 */
async function validateLicenseOnAction(): Promise<LicenseCheckResult> {
  // 30초 내 이전 결과가 있으면 캐시 반환
  if (lastValidation && Date.now() - lastValidation.timestamp < VALIDATION_CACHE_TTL) {
    return lastValidation.result;
  }

  try {
    const license = await getLicense();

    if (!license) {
      return { valid: false, reason: "NOT_FOUND" };
    }

    const result = await callValidationAPI(license);

    if (!result.valid) {
      // 서버가 라이선스 무효/부재/정지를 확정한 경우 로컬 라이선스 정리 → 활성화 화면으로 복귀.
      // INTERNAL_ERROR는 네트워크 오류에도 반환되므로 제외(오프라인 시 정상 사용자 로그아웃 방지).
      if (
        result.reason === "DEVICE_MISMATCH" ||
        result.reason === "SUSPENDED" ||
        result.reason === "NOT_FOUND" ||
        result.reason === "INVALID_REQUEST" ||
        result.reason === "INACTIVE"
      ) {
        await removeLicense();
      }
    }

    lastValidation = { result, timestamp: Date.now() };
    return result;
  } catch (error) {
    console.error("[License Validator] Error:", error);
    return { valid: false, reason: "INTERNAL_ERROR" };
  }
}

export default defineBackground(() => {
  // 쿠팡윙 요청 큐 — 모든 탭의 wing-queue 포트가 큐 하나를 공유한다.
  const workerEpoch = crypto.randomUUID();
  // 세션 단위 요청 한도 — 최근 WING_SESSION_WINDOW_MS 동안 WING_SESSION_LIMIT 건까지. 429 를 받으면 잠시 잠근다.
  const sessionBudget = createSessionBudget({
    limit: WING_SESSION_LIMIT,
    windowMs: WING_SESSION_WINDOW_MS,
    cooldownMs: WING_SESSION_COOLDOWN_MS,
    now: Date.now,
  });
  const wingExecutor = createWingExecutor({
    budget: sessionBudget,
    search: executeWingSearch,
    getTokenFingerprint: async () => fingerprint((await getLicense())?.activationToken),
    getSessionFingerprint: () => readSessionFingerprint(getWingCookie),
    // 큐는 아래에서 만든다 — 콜백이 불릴 때(실행 중)는 이미 있다.
    ...createExecutorCallbacks({
      queue: { clearCache: () => wingQueue.clearCache() },
      invalidateValidationCache,
    }),
    now: Date.now,
  });
  const wingQueue = createWingQueue({
    execute: wingExecutor,
    nextSendAt: () => sessionBudget.nextAvailableAt(),
    sendIntervalMs: WING_BUDGET_SEND_INTERVAL_MS,
    now: Date.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  const wingQueueHost = createWingQueueHost({
    queue: wingQueue,
    workerEpoch,
    keepAlive: {
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      ping: () => browser.runtime.getPlatformInfo(),
    },
  });
  // SW 를 깨운 연결 이벤트를 놓치지 않도록 동기로 등록한다.
  browser.runtime.onConnect.addListener(wingQueueHost.onConnect);

  // Handle extension icon click - always open license page
  browser.action.onClicked.addListener(async () => {
    const licensePageUrl = browser.runtime.getURL("/license.html");
    await browser.tabs.create({ url: licensePageUrl });
  });

  // Initialize context menus only if license is valid
  initializeContextMenus();

  // 쿠팡윙 세션 · 저장 라이선스가 바뀌면 큐 세대 · 래치 · 메뉴에 알린다.
  registerBackgroundListeners({
    cookies: browser.cookies,
    storage: browser.storage,
    queue: wingQueue,
    executor: wingExecutor,
    getSessionFingerprint: () => readSessionFingerprint(getWingCookie),
    onLicenseChanged: initializeContextMenus,
  });

  async function initializeContextMenus() {
    const hasLicense = await isLicenseValid();

    // Remove all existing menus first
    await browser.contextMenus.removeAll();

    if (!hasLicense) {
      // No license - show only activation menu
      browser.contextMenus.create({
        id: "activate_license",
        title: "라이선스 활성화",
        contexts: ["page"],
      });
      return;
    }

    browser.contextMenus.create({
      id: MESSAGE_TYPE.VIEW_PRODUCT_METRICS,
      title: "쿠팡 상품 지표보기",
      contexts: ["page"],
      documentUrlPatterns: [
        "https://www.coupang.com/*",
        "https://shop.coupang.com/*",
      ],
    });
  }

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    if (!tab?.id) return;

    // Handle activation menu click
    if (info.menuItemId === "activate_license") {
      const licensePageUrl = browser.runtime.getURL("/license.html");
      await browser.tabs.create({ url: licensePageUrl });
      return;
    }

    if (info.menuItemId === MESSAGE_TYPE.VIEW_PRODUCT_METRICS) {
      // 매번 서버에 라이선스 체크
      const result = await validateLicenseOnAction();
      if (!result.valid) {
        console.warn("[bg] License validation failed:", result.reason);

        try {
          await browser.tabs.sendMessage(tab.id, {
            type: MESSAGE_TYPE.LICENSE_INVALID,
            reason: result.reason,
            message: result.message,
          });
        } catch {
          // tab이 닫혔거나 content script가 없는 경우 무시
        }

        await initializeContextMenus();
        return;
      }

      try {
        // 쿠키 값은 보내지 않고 세션이 있는지만 보낸다.
        const message = await buildViewMetricsMessage(tab.id, getWingCookie);

        await browser.tabs.sendMessage(tab.id, message);
      } catch (err: any) {
        if (!err.message?.includes("Receiving end does not exist")) {
          console.error("[bg] failed to send message", err);
        }
      }
    }

    if (info.menuItemId === MESSAGE_TYPE.PCID_INIT) {
    }
  });

  browser.runtime.onMessage.addListener(
    (
      msg:
        | { type: MESSAGE_TYPE.LICENSE_CHECK }
        | {
            type: MESSAGE_TYPE.LICENSE_ACTIVATE;
            identifier: string;
            licenseKey: string;
            confirm?: boolean;
          }
        | { type: MESSAGE_TYPE.LICENSE_DEACTIVATE }
        | { type: MESSAGE_TYPE.LICENSE_VALIDATE },
      sender,
      sendResponse: (response: LicenseActivateResponse) => void,
    ) => {
      (async () => {
        if (msg.type === MESSAGE_TYPE.LICENSE_CHECK) {
          const isValid = await isLicenseValid();
          const license = await getLicense();
          sendResponse({
            ok: isValid,
            license: license || undefined,
          });
        }

        if (msg.type === MESSAGE_TYPE.LICENSE_ACTIVATE) {
          const { identifier, licenseKey, confirm: confirmed } = msg as {
            type: MESSAGE_TYPE.LICENSE_ACTIVATE;
            identifier: string;
            licenseKey: string;
            confirm?: boolean;
          };

          const deviceId = await getOrCreateDeviceId();

          const response = await activateLicense({
            identifier,
            licenseKey,
            deviceId,
            confirm: confirmed,
          });

          if (response.ok && response.license) {
            await saveLicense(response.license);
            invalidateValidationCache();
          }

          sendResponse(response);
        }

        if (msg.type === MESSAGE_TYPE.LICENSE_DEACTIVATE) {
          const license = await getLicense();
          if (license) {
            const deviceId = await getOrCreateDeviceId();
            const response = await deactivateLicense({
              activationToken: license.activationToken,
              deviceId,
              system: license.system,
            });

            if (response.ok) {
              await removeLicense();
              invalidateValidationCache();
            }

            sendResponse({ ok: response.ok, message: response.message });
          } else {
            sendResponse({ ok: false, message: "라이선스가 없습니다." });
          }
        }

        if (msg.type === MESSAGE_TYPE.LICENSE_VALIDATE) {
          const result = await validateLicenseOnAction();
          sendResponse({ ok: result.valid, reason: result.reason, message: result.message });
        }
      })();

      return true;
    },
  );

  browser.webNavigation.onHistoryStateUpdated.addListener((details) => {
    browser.tabs
      .sendMessage(details.tabId, {
        type: MESSAGE_TYPE.EXCEL_DOWNLOAD_BANNER_INIT,
      })
      .catch((err: any) => {
        if (!err.message?.includes("Receiving end does not exist")) {
          console.error("[bg] failed to send navigation message", err);
        }
      });
  });
});
