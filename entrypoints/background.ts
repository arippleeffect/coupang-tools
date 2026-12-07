import {
  COUPANG_COOKIE_KEY,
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
import { fetchSearchRestriction } from "@/modules/api/wing-restriction";
import {
  RESTRICTION_CHECK_TTL_MS,
  WING_BUDGET_SEND_INTERVAL_MS,
  WING_SESSION_COOLDOWN_MS,
  WING_SESSION_LIMIT,
  WING_SESSION_WINDOW_MS,
} from "@/modules/core/wing-queue-config";
import { createSessionBudget } from "@/modules/core/session-budget";
import { createRestrictionGate } from "@/modules/core/restriction-gate";
import { createGatedWingExecutor } from "@/modules/core/wing-executor";

const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY;
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;

// 7일 캐시 (일주일에 한 번 서버 검증)
const VALIDATION_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const VALIDATION_CACHE_KEY = "ct_license_validation_cache";

async function loadCachedValidation(): Promise<{ result: LicenseCheckResult; timestamp: number } | null> {
  const data = await browser.storage.local.get(VALIDATION_CACHE_KEY);
  return data[VALIDATION_CACHE_KEY] ?? null;
}

async function saveCachedValidation(result: LicenseCheckResult): Promise<void> {
  await browser.storage.local.set({
    [VALIDATION_CACHE_KEY]: { result, timestamp: Date.now() },
  });
}

async function invalidateValidationCache(): Promise<void> {
  await browser.storage.local.remove(VALIDATION_CACHE_KEY);
}

/**
 * 라이선스 검증 API 호출
 */
async function callValidationAPI(license: LicenseInfo): Promise<LicenseCheckResult> {
  try {
    const deviceId = await getOrCreateDeviceId();

    const response = await fetch(`${SUPABASE_URL}/functions/v1/license-check`, {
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
 * 라이선스 검증 (7일 캐시로 주 1회 서버 검증)
 */
async function validateLicenseOnAction(): Promise<LicenseCheckResult> {
  // 7일 이내 캐시가 있으면 반환
  const cached = await loadCachedValidation();
  if (cached && Date.now() - cached.timestamp < VALIDATION_CACHE_TTL) {
    return cached.result;
  }

  try {
    const license = await getLicense();

    if (!license) {
      return { valid: false, reason: "NOT_FOUND" };
    }

    const result = await callValidationAPI(license);

    if (!result.valid) {
      if (result.reason === "DEVICE_MISMATCH" || result.reason === "SUSPENDED") {
        await removeLicense();
      }
    }

    await saveCachedValidation(result);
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
  // 카탈로그 매칭 제한(비정상 상품 등록 감지 → 7일) 확인. 결과는 로그인 세션별로 10분 다시 쓴다.
  const restrictionGate = createRestrictionGate({
    check: () => fetchSearchRestriction(),
    getSessionKey: async () =>
      (await browser.cookies.get({ name: "sxSessionId", url: "https://wing.coupang.com" }))?.value,
    now: Date.now,
    ttlMs: RESTRICTION_CHECK_TTL_MS,
  });
  const wingQueue = createWingQueue({
    // 상세 자동 조회 · 재시도 버튼 · 목록 지표보기의 검색이 모두 여기서 제한 확인을 거친다.
    execute: createGatedWingExecutor({
      isRestricted: () => restrictionGate.isRestricted(),
      budget: sessionBudget,
      search: executeWingSearch,
    }),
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

  // Re-initialize context menus when license status changes
  browser.storage.onChanged.addListener(async (changes, areaName) => {
    if (areaName === "local" && changes.ct_license) {
      await initializeContextMenus();
    }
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

    // Has license - show all menus
    browser.contextMenus.create({
      id: MESSAGE_TYPE.ROCKETGROSS_EXPORT_EXCEL,
      title: "로켓그로스 반출 액셀 다운로드",
      contexts: ["page"],
      documentUrlPatterns: ["https://wing.coupang.com/*"],
    });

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
        const token = await browser.cookies.get({
          name: COUPANG_COOKIE_KEY.XSRF_TOKEN,
          url: "https://wing.coupang.com",
        });
        const sessionCookie = await browser.cookies.get({
          name: "sxSessionId",
          url: "https://wing.coupang.com",
        });

        // 목록 카드를 그리기 전에 한 번 확인한다. 큐에 들어갈 카드별 검색은 같은 결과를 다시 쓴다.
        if (token && sessionCookie && (await restrictionGate.isRestricted())) {
          await browser.tabs.sendMessage(tab.id, { type: MESSAGE_TYPE.SEARCH_RESTRICTED });
          return;
        }

        const message = {
          type: MESSAGE_TYPE.VIEW_PRODUCT_METRICS,
          tab: tab.id,
          token: sessionCookie ? token : null,
        };

        await browser.tabs.sendMessage(tab.id, message);
      } catch (err: any) {
        if (!err.message?.includes("Receiving end does not exist")) {
          console.error("[bg] failed to send message", err);
        }
      }
    }

    if (info.menuItemId === MESSAGE_TYPE.ROCKETGROSS_EXPORT_EXCEL) {
      const result = await validateLicenseOnAction();
      if (!result.valid) {
        console.warn("[bg] License validation failed for ROCKETGROSS_EXPORT_EXCEL:", result.reason);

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

      const message = {
        type: MESSAGE_TYPE.ROCKETGROSS_EXPORT_EXCEL,
        tabId: tab.id,
      };

      try {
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
            email: string;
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
          const { email, licenseKey, confirm: confirmed } = msg as {
            type: MESSAGE_TYPE.LICENSE_ACTIVATE;
            email: string;
            licenseKey: string;
            confirm?: boolean;
          };

          const deviceId = await getOrCreateDeviceId();

          const response = await activateLicense({
            email,
            licenseKey,
            deviceId,
            confirm: confirmed,
          });

          if (response.ok && response.license) {
            await saveLicense(response.license);
            await invalidateValidationCache();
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
            });

            if (response.ok) {
              await removeLicense();
              await invalidateValidationCache();
            }

            sendResponse({ ok: response.ok, message: response.message });
          } else {
            sendResponse({ ok: false, message: "라이선스가 없습니다." });
          }
        }

        if (msg.type === MESSAGE_TYPE.LICENSE_VALIDATE) {
          const result = await validateLicenseOnAction();
          sendResponse({ ok: result.valid, reason: result.reason, message: result.message } as any);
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
