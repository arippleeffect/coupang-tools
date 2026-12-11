import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  // 돈크라테스 허브(next dev, 3000)와 포트 충돌 방지 — wxt 기본 3000 → 3001 고정.
  dev: { server: { port: 3001 } },
  manifestVersion: 3,
  manifest: {
    name: "쿠팡 지표 분석",
    version: "1.0.15",
    // 고정 익스텐션 ID(kgalbgcobilclcopmlonhjokfholbmho) — product-metrics(edge function) Origin 화이트리스트와 짝.
    // 개인키 ~/.config/coupang-tools/ext-private.pem (레포 밖).
    key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnvKygpMKI/Zhq5hk/G1iaMGuGhkXQtGNK0NNVxVO2wy+awCDCb8aa7tmr1VtogFvQ+P5hYY9j7TK6DNS1+Ru3h8jhGCuRgoZtZf/TXN+jQ2J9GnzirQ7QTOhwqb7MrTwNAOaNxLaU1N+VPbksQUf9cdHQJk/OBz6x+vwA/iqadkVk0jL+GhrAnDmUmLyJPXL2OCpC4jwLeqAPPtOqMSpk899h4y3y8Cu9wXS6VW0ecD6Q9u/H5Lsch+N4E+h11Q1okaMfRAxlYxox5Jvs6RNm+1zlYXdorbmqbF8MaC6F2duWQRVMLw82iJQ4MYh4KMPkum/9E66ZexNYrXpzQBoYQIDAQAB",
    permissions: ["contextMenus", "cookies", "webNavigation", "storage"],
    host_permissions: ["https://wing.coupang.com/*"],
    minimum_chrome_version: "114",
  },
});
