import { installPageNetworkInterceptor } from "@/modules/features/option-price/page-network-patch";

export default defineContentScript({
  matches: ["https://www.coupang.com/*"],
  world: "MAIN",
  runAt: "document_start",
  main() {
    installPageNetworkInterceptor();
  },
});
