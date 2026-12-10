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

describe("리스트 카드 최종가 파싱", () => {
  it("할인 상품에서 정가 del 을 무시하고 최종가를 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <span class="PriceInfo_priceInfo__VARjb"><span class="PriceInfo_discountRate__EsQ8I">75%</span><del class="PriceInfo_basePrice__8BQ32">40,000원</del></span>
        <div class="Price_price__tegCy"><div data-testid="wp-ui-biz-badge"><strong class="Price_priceValue__A4KOr fw-mr-[5px]">9,900원</strong><img alt=""></div></div>
      </div>
    `);

    expect(parseListCardPrice(li)).toBe(9900);
  });

  it("정상가 상품에서 최종가를 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <div class="Price_price__tegCy"><strong class="Price_priceValue__A4KOr">22,540원</strong></div>
      </div>
    `);

    expect(parseListCardPrice(li)).toBe(22540);
  });

  it("가격범위(최종가 2개)면 null 을 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <strong class="Price_priceValue__A4KOr">10,000원</strong>
        <span>~</span>
        <strong class="Price_priceValue__A4KOr">20,000원</strong>
      </div>
    `);

    expect(parseListCardPrice(li)).toBeNull();
  });

  it("최종가가 없으면(품절 등) null 을 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <span class="fw-text-bluegray-500">품절</span>
      </div>
    `);

    expect(parseListCardPrice(li)).toBeNull();
  });

  it("검색 결과 카드(fw-font-bold 최종가)에서 개당가·배송비를 무시하고 최종가를 반환한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz"><div class="custom-oos">
        <div class="custom-oos fw-flex fw-flex-wrap fw-items-center fw-gap-y-[1px]">
          <div class="custom-oos fw-text-[20px]/[24px] fw-font-bold fw-mr-[4px] fw-text-bluegray-900"><span>28,900원</span></div>
          <span class="custom-oos fw-text-[12px]/[15px] fw-text-bluegray-900">(1개당 289원)</span>
        </div>
        <div class="TextBadge_feePrice__n_gta fw-mt-[2px]" data-badge-type="feePrice">배송비 3,000원</div>
      </div></div>
    `);

    expect(parseListCardPrice(li)).toBe(28900);
  });

  it("검색 결과 카드에서 할인 전 정가(line-through)를 무시한다", () => {
    const li = makeLi(`
      <div class="PriceArea_priceArea__NntJz">
        <del class="fw-text-bluegray-500 fw-text-[20px] fw-font-bold fw-line-through">26,240원</del>
        <div class="fw-text-red-700 fw-text-[20px] fw-font-bold"><span>25,240원</span></div>
      </div>
    `);

    expect(parseListCardPrice(li)).toBe(25240);
  });

  it("PriceArea 래퍼가 없는 구조변형이면 null 을 반환한다", () => {
    const li = makeLi(`<strong class="Price_priceValue__A4KOr">25,240원</strong>`);

    expect(parseListCardPrice(li)).toBeNull();
  });
});

describe("리스트 카드 변환 시 표시가 캡처", () => {
  it("스캔 시 각 카드의 표시가를 상품 상태에 담는다", () => {
    const list = makeProductList(
      `<li class="ProductUnit_productUnit__Qd6sv">
         <a href="/vp/products/111?itemId=1&vendorItemId=2"></a>
         <div class="PriceArea_priceArea__NntJz">
           <strong class="Price_priceValue__A4KOr">25,240원</strong>
         </div>
       </li>`
    );

    const [product] = liElementsToProducts(list);

    expect(product.listCardPrice).toBe(25240);
  });

  it("카드에서 상품명을 읽는다", () => {
    const list = makeProductList(
      `<li class="ProductUnit_productUnit__Qd6sv">
         <a href="/vp/products/333?itemId=5&vendorItemId=6"></a>
         <div class="ProductUnit_productNameV2__cV9cw">여성 스트라이프 긴팔 티셔츠 2개 세트</div>
       </li>`
    );

    const [product] = liElementsToProducts(list);

    expect(product.productName).toBe("여성 스트라이프 긴팔 티셔츠 2개 세트");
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
