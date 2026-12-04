import { defineWebExtConfig } from "wxt";

// dev 크롬 프로필을 고정한다 — dev 서버가 다시 켜져도(modules/ 수정 시 「Config changed」로 재시작) 쿠팡윙 로그인과
// 라이선스가 남는다. 프로필은 git 제외 폴더(.wxt/)에 둔다. 개발용 설정이며 빌드 결과물에는 영향이 없다.
export default defineWebExtConfig({
  chromiumArgs: ["--user-data-dir=./.wxt/chrome-data"],
});
