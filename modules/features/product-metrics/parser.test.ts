import { describe, it, expect } from "vitest";
import { parseListCardPrice, liElementsToProducts } from "./parser";

/** innerHTML 로 li 요소를 만들어 반환 */
function makeLi(inner: string): HTMLElement {
  const li = document.createElement("li");
  li.innerHTML = inner;
  return li;
}

/** li HTML 조각들로 상품 리스트 컬렉션을 만들어 반환 */
function makeProductList(
  ...lis: string[]
): HTMLCollectionOf<HTMLLIElement> {
  const ul = document.createElement("ul");
  ul.innerHTML = lis.join("");
  return ul.getElementsByTagName("li");
}

describe("리스트 카드 메인 볼드 최종가 파싱", () => {
  it("할인 상품(빨강)에서 del 정가·개당가를 무시하고 메인 볼드 최종가를 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <del class="fw-text-bluegray-500 fw-text-[20px] fw-font-bold fw-line-through">26,240원</del>
        <div class="fw-text-red-700 fw-text-[20px] fw-font-bold"><span>25,240원</span></div>
        <span class="fw-text-bluegray-600 fw-text-[12px]">(1개당 1,262원)</span>
      </div>
    `);

    expect(parseListCardPrice(li)).toBe(25240);
  });

  it("폰트 크기 토큰에 라인하이트 접미사(/[24px])가 붙어도 메인 볼드 최종가를 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <div class="custom-oos fw-text-[20px]/[24px] fw-font-bold fw-mr-[4px] fw-text-bluegray-900"><span>22,900원</span></div>
        <span class="custom-oos fw-text-[12px]/[15px] fw-text-bluegray-900">(1개당 22,900원)</span>
      </div>
    `);

    expect(parseListCardPrice(li)).toBe(22900);
  });

  it("정상가 상품(회색)에서 메인 볼드 최종가를 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <div class="fw-text-bluegray-900 fw-text-[20px] fw-font-bold"><span>22,540원</span></div>
        <span class="fw-text-bluegray-600 fw-text-[12px]">(1개당 22,540원)</span>
      </div>
    `);

    expect(parseListCardPrice(li)).toBe(22540);
  });

  it("가격범위(볼드 최종가 2개)면 null 을 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <div class="fw-text-bluegray-900 fw-text-[20px] fw-font-bold"><span>10,000원</span></div>
        <span>~</span>
        <div class="fw-text-bluegray-900 fw-text-[20px] fw-font-bold"><span>20,000원</span></div>
      </div>
    `);

    expect(parseListCardPrice(li)).toBeNull();
  });

  it("볼드 최종가가 없으면(품절 등) null 을 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <span class="fw-text-bluegray-500">품절</span>
      </div>
    `);

    expect(parseListCardPrice(li)).toBeNull();
  });

  it("신형 마크업(strong.Price_priceValue__)에서 del 정가를 무시하고 최종가를 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <span class="PriceInfo_priceInfo__VARjb">
          <span class="PriceInfo_discountRate__EsQ8I">75%</span>
          <del class="PriceInfo_basePrice__8BQ32">40,000원</del>
        </span>
        <div class="Price_price__tegCy">
          <strong class="Price_priceValue__A4KOr fw-mr-[5px]">9,900원</strong>
        </div>
      </div>
    `);

    expect(parseListCardPrice(li)).toBe(9900);
  });

  it("신형 마크업 가격범위(Price_priceValue 2개)면 null 을 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <strong class="Price_priceValue__A4KOr">10,000원</strong>
        <span>~</span>
        <strong class="Price_priceValue__A4KOr">20,000원</strong>
      </div>
    `);

    expect(parseListCardPrice(li)).toBeNull();
  });

  it("PriceArea 래퍼가 없는 구조변형이면 null 을 반환한다", () => {
    const li = makeLi(`<div class="fw-text-[20px] fw-font-bold"><span>25,240원</span></div>`);

    expect(parseListCardPrice(li)).toBeNull();
  });
});

describe("리스트 카드 변환 시 표시가 캡처", () => {
  it("스캔 시 각 카드의 볼드 표시가를 상품 상태에 담는다", () => {
    const list = makeProductList(
      `<li class="ProductUnit_productUnit__Qd6sv">
         <a href="/vp/products/111?itemId=1&vendorItemId=2"></a>
         <div class="PriceArea_priceArea__NntJz">
           <div class="fw-text-red-700 fw-text-[20px] fw-font-bold"><span>25,240원</span></div>
         </div>
       </li>`
    );

    const [product] = liElementsToProducts(list);

    expect(product.listCardPrice).toBe(25240);
  });

  it("카드 표시가를 못 읽으면 listCardPrice 는 undefined 로 남는다", () => {
    const list = makeProductList(
      `<li class="ProductUnit_productUnit__Qd6sv">
         <a href="/vp/products/222?itemId=3&vendorItemId=4"></a>
         <div class="PriceArea_priceArea__NntJz">
           <span class="fw-text-bluegray-500">품절</span>
         </div>
       </li>`
    );

    const [product] = liElementsToProducts(list);

    expect(product.listCardPrice).toBeUndefined();
  });
});
