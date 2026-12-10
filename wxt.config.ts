import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  // 돈크라테스 허브(next dev, 3000)와 포트 충돌 방지 — wxt 기본 3000 → 3001 고정.
  dev: { server: { port: 3001 } },
  manifestVersion: 3,
  manifest: {
    name: "쿠팡 지표 분석 - 내부",
    version: "1.0.10",
    permissions: ["contextMenus", "cookies", "webNavigation", "storage"],
    host_permissions: ["https://wing.coupang.com/*"],
    minimum_chrome_version: "114",
  },
});
