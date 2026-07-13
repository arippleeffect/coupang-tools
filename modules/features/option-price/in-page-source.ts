import type { OptionPrice } from "@/types";
import { parseAttributeVendorItemMap } from "./parser";

/**
 * 격리 월드(content script)에서 읽을 수 있는 정적 <script> 텍스트 중
 * __next_f(RSC 직렬화) 를 포함한 것들을 이어붙여 반환한다.
 *
 * content script 는 page world 변수(window.__next_f)에 접근할 수 없으므로
 * DOM 에 박혀 있는 정적 script 텍스트만 1차 소스로 사용한다.
 *
 * @returns __next_f 포함 script 텍스트 (없으면 빈 문자열)
 */
export function collectNextFText(): string {
  const scripts = document.querySelectorAll("script");
  let text = "";
  scripts.forEach((script) => {
    const content = script.textContent;
    if (content && content.includes("__next_f")) {
      text += content;
    }
  });
  return text;
}

/**
 * in-page 정적 script 텍스트에서 옵션별 가격을 동기 추출한다.
 * 격리 월드 제약상 page-world(window.__next_f)는 접근 불가하며,
 * soft-nav 시 재주입되지 않아 폴백이 무효이므로 정적 script 만 신뢰한다.
 * currentPid 로 옵션을 스코핑해 soft-nav 후 이전 상품 데이터 오파싱을 차단한다.
 *
 * @param currentPid - 현재 상세 페이지의 productId (스코핑 기준)
 * @returns 옵션 가격 배열 (소스 없음/파싱 불가/pid 불일치면 빈 배열)
 */
export function getInPageOptionPrices(currentPid: string): OptionPrice[] {
  return parseAttributeVendorItemMap(collectNextFText(), currentPid);
}
