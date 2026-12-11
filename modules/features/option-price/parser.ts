import type {
  OptionPrice,
  OptionPriceInfo,
  PriceComparison,
} from "@/types";

/**
 * vp/products 상세 페이지 RSC 텍스트(self.__next_f.push)에서
 * atfData.options.attributeVendorItemMap 객체를 추출해 옵션별 가격으로 변환한다.
 *
 * - salePrice/couponPrice 는 quantityBase[0].price 값(authoritative, 콤마 제거 정수).
 * - apiUrlMap.addToCartUrl 의 price= 와 교차검증하되 불일치 시 quantityBase 값을 채택.
 * - soft-nav 로 이전+현재 상품 script 가 이어붙어도, addToCartUrl 의 productId 가
 *   currentPid 와 일치하는 옵션만 채택한다(다른 상품 데이터 오파싱 차단).
 *
 * @param text - RSC 직렬화 문자열(이스케이프된 JSON)
 * @param currentPid - 현재 상세 페이지의 productId (스코핑 기준)
 * @returns 옵션 가격 배열 (파싱 불가/0건/pid 불일치면 빈 배열)
 */
export function parseAttributeVendorItemMap(
  text: string,
  currentPid: string,
): OptionPrice[] {
  const map = extractAttributeVendorItemMap(text);

  const options: OptionPrice[] = [];
  for (const value of Object.values(map)) {
    const pid = parseUrlProductId(value.apiUrlMap?.addToCartUrl);
    if (pid !== currentPid) continue;
    const option = toOptionPrice(value);
    if (option) options.push(option);
  }
  return options;
}

/**
 * 옵션 가격 비교 결과를 계산한다.
 * soldOut 옵션은 제외하며, 잔여 옵션의 salePrice/couponPrice 가 각각 모두 같으면
 * 매출 계산 가능(calculable)으로 판정한다. (잔여 1개도 동일가로 간주)
 *
 * @param options - 옵션 가격 배열
 * @returns 비교 결과 (잔여 옵션, 동일가 여부, 계산 가능 여부)
 */
export function comparePrices(options: OptionPrice[]): PriceComparison {
  const inStock = options.filter((o) => !o.soldOut);

  const allSalePriceEqual =
    inStock.length > 0 &&
    new Set(inStock.map((o) => o.salePrice)).size === 1;
  const allCouponPriceEqual =
    inStock.length > 0 &&
    new Set(inStock.map((o) => o.couponPrice)).size === 1;

  return {
    allSalePriceEqual,
    allCouponPriceEqual,
    calculable: allSalePriceEqual && allCouponPriceEqual && inStock.length >= 1,
    options: inStock,
  };
}

/**
 * 상세 매출 결정 결과. 숨김일 때 reason 으로 사유를 구분한다.
 * - PRICE_DIFF: 옵션가 실제 상이 → "판매가 상이" 문구 표시 가능.
 * - NO_DATA: 유효 옵션/판매량 부재 → 가격 상이로 단정하지 않는 중립 문구.
 */
export type RevenueDecision = {
  revenue?: number;
  hidden: boolean;
  reason?: "PRICE_DIFF" | "NO_DATA";
};

/**
 * 상세 페이지 매출 표시 여부·값을 결정한다.
 * soldOut·가격 null 옵션을 제외한 유효 옵션을 기준으로:
 * - 유효 옵션 0개 또는 판매량이 유한하지 않으면 숨김.
 * - 유효 옵션의 couponPrice(effective base)가 서로 다르면 숨김(allCouponPriceEqual 만 사용, calculable 아님).
 * - 기존 quantity-info API 판정이 상이면 숨김(OR).
 * - 그 외에는 공통 couponPrice × 판매량을 매출로 표시.
 *
 * 숨김일 때는 사유(reason)도 함께 반환한다:
 * - PRICE_DIFF: 옵션가가 실제로 상이(경고 문구에 "판매가 상이" 표기 가능).
 * - NO_DATA: 유효 옵션 없음/판매량 없음 등 데이터 부재(가격 상이로 단정 금지).
 *
 * @param options - __next_f 에서 추출한 옵션 가격 배열
 * @param sales - 판매량(sales28d, 없으면 undefined)
 * @param apiHasPriceDifference - quantity-info API 옵션가 상이 판정
 * @returns 매출값(숨김이면 생략)과 숨김 여부, 숨김 사유
 */
export function decideDetailRevenue(
  options: OptionPrice[],
  sales: number | undefined,
  apiHasPriceDifference: boolean,
): RevenueDecision {
  const cmp = comparePrices(options);
  if (cmp.options.length === 0) return { hidden: true, reason: "NO_DATA" };
  if (typeof sales !== "number" || !Number.isFinite(sales)) {
    return { hidden: true, reason: "NO_DATA" };
  }
  if (!cmp.allCouponPriceEqual) return { hidden: true, reason: "PRICE_DIFF" };
  if (apiHasPriceDifference === true) {
    return { hidden: true, reason: "PRICE_DIFF" };
  }
  return { revenue: cmp.options[0].couponPrice * sales, hidden: false };
}

/**
 * 두 소스(우선순위)로 상세 매출을 결정한다.
 * 1차: in-page __next_f 옵션(couponPrice 권위). 옵션이 하나라도 있으면 이 소스만으로 판정하고
 *      network 옵션가는 무시한다(__next_f 가 실제 상품 옵션의 진실이므로).
 * 2차 폴백: __next_f 옵션이 하나도 없을 때(soft-nav 로 정적 script 미재주입 등)만
 *      network quantity-info 옵션가(salePrice)로 계산한다.
 * 각 소스에서 잔여 옵션가가 모두 같아야 계산, 하나라도 다르면 숨김(경고).
 *
 * @param nextfOptions - in-page __next_f 옵션 가격 배열
 * @param quantityInfoOptions - network quantity-info 옵션 가격 배열(없으면 null)
 * @param sales - 판매량(sales28d, 없으면 undefined)
 * @returns 매출값(숨김이면 생략)과 숨김 여부
 */
export function decideDetailRevenueWithSources(
  nextfOptions: OptionPrice[],
  quantityInfoOptions: OptionPriceInfo[] | null,
  sales: number | undefined,
): RevenueDecision {
  if (typeof sales !== "number" || !Number.isFinite(sales)) {
    return { hidden: true, reason: "NO_DATA" };
  }

  if (nextfOptions.length > 0) {
    const cmp = comparePrices(nextfOptions);
    if (cmp.options.length === 0) return { hidden: true, reason: "NO_DATA" };
    if (!cmp.allCouponPriceEqual) return { hidden: true, reason: "PRICE_DIFF" };
    return { revenue: cmp.options[0].couponPrice * sales, hidden: false };
  }

  if (quantityInfoOptions && quantityInfoOptions.length > 0) {
    const prices = new Set(quantityInfoOptions.map((o) => o.salePrice));
    if (prices.size !== 1) return { hidden: true, reason: "PRICE_DIFF" };
    return { revenue: quantityInfoOptions[0].salePrice * sales, hidden: false };
  }

  return { hidden: true, reason: "NO_DATA" };
}

type AttributeVendorItem = {
  itemId?: number;
  vendorItemId?: number;
  itemName?: string;
  soldOut?: boolean;
  apiUrlMap?: { addToCartUrl?: string };
  quantityBase?: {
    price?: {
      salePrice?: string | null;
      couponPrice?: string | null;
      finalPrice?: string | null;
    };
  }[];
};

/**
 * RSC 텍스트에서 attributeVendorItemMap 객체를 "전부" 찾아 병합한다.
 * \" -> " 로 이스케이프를 해제한 뒤, 텍스트에 등장하는 모든 attributeVendorItemMap
 * 블록을 문자열 인식 중괄호 매칭으로 각각 잡아 JSON.parse 하고 하나로 합친다.
 * soft-nav 로 이전+현재 상품 script 가 concat 돼도 두 블록 모두 후보에 오른다
 * (실제 productId 스코핑은 parseAttributeVendorItemMap 이 옵션 단위로 수행).
 */
function extractAttributeVendorItemMap(
  text: string,
): Record<string, AttributeVendorItem> {
  const unescaped = unescapeFlight(text);
  const key = '"attributeVendorItemMap":';
  const merged: Record<string, AttributeVendorItem> = {};

  let searchFrom = 0;
  while (true) {
    const keyIndex = unescaped.indexOf(key, searchFrom);
    if (keyIndex === -1) break;

    const start = unescaped.indexOf("{", keyIndex + key.length);
    if (start === -1) break;

    const end = findObjectEnd(unescaped, start);
    if (end === -1) {
      searchFrom = keyIndex + key.length;
      continue;
    }

    try {
      Object.assign(merged, JSON.parse(unescaped.slice(start, end + 1)));
    } catch {
      // 이 블록은 건너뛰고 다음 블록 탐색을 이어간다.
    }
    searchFrom = end + 1;
  }

  return merged;
}

/**
 * script textContent(JS 문자열 리터럴 레벨)의 백슬래시 이스케이프를 JSON 레벨로 되돌린다.
 * RSC flight 는 JSON(1차)을 다시 JS 문자열 리터럴(2차)로 감싸므로, 값 내부의 `"` 는
 * `\\\"`(백슬래시2 + 백슬래시-따옴표)로 이중 이스케이프된다.
 * - `\\` → `\` : 이름에 `"` 가 든 옵션(예: `27"`)의 JSON 이스케이프(`\"`)를 보존한다.
 * - `\"` → `"` : JSON 구분자 따옴표.
 * - 그 밖의 `\x`(예: `&`)는 JSON.parse 가 해석하도록 그대로 둔다.
 * 단일 replace(/\\"/g,'"') 는 `\\\"` 를 `\\"` 로 잘못 만들어 findObjectEnd 의 문자열
 * 매칭을 desync 시키므로(→ 블록 통째 드롭), 백슬래시 이스케이프를 순차로 정정한다.
 */
function unescapeFlight(text: string): string {
  return text.replace(/\\([\s\S])/g, (_, ch) =>
    ch === '"' ? '"' : ch === "\\" ? "\\" : "\\" + ch,
  );
}

/**
 * start(여는 중괄호) 위치부터 문자열 인식 중괄호 매칭으로 짝이 되는 닫는 중괄호
 * 인덱스를 찾는다. 짝을 못 찾으면 -1.
 */
function findObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * attributeVendorItemMap 의 값 1건을 OptionPrice 로 변환한다.
 * 유효 base = couponPrice ?? finalPrice ?? salePrice (같은 __next_f 소스 내 폴백).
 * 세 값이 모두 없을 때만 옵션을 드롭한다(비쿠폰 정상 상품이 숨겨지지 않도록).
 * couponPrice 필드에는 이 effective base 를 채워 상이 판정도 동일 우선순위 가격으로 수행.
 */
function toOptionPrice(value: AttributeVendorItem): OptionPrice | null {
  if (value.itemId == null || value.vendorItemId == null) return null;

  const salePrice = parsePriceString(value.quantityBase?.[0]?.price?.salePrice);
  const couponPrice = parsePriceString(value.quantityBase?.[0]?.price?.couponPrice);
  const finalPrice = parsePriceString(value.quantityBase?.[0]?.price?.finalPrice);

  // 비쿠폰 정상가 폴백(의도적, AC-E, 유저 승인): 쿠폰가 없으면 finalPrice→salePrice
  // 순으로 effective base 를 정해 비쿠폰 정상 상품 매출을 표시한다.
  const effectiveBase = couponPrice ?? finalPrice ?? salePrice;
  if (effectiveBase == null) return null;

  const urlPrice = parseUrlPrice(value.apiUrlMap?.addToCartUrl);
  if (urlPrice != null && salePrice != null && urlPrice !== salePrice) {
    console.warn(
      `[option-price] price mismatch: quantityBase=${salePrice} addToCartUrl=${urlPrice} (quantityBase 채택)`,
    );
  }

  return {
    itemId: value.itemId,
    vendorItemId: value.vendorItemId,
    salePrice: salePrice ?? effectiveBase,
    couponPrice: effectiveBase,
    soldOut: value.soldOut === true,
    optionName: value.itemName,
  };
}

/** "16,000" 같은 콤마 포함 문자열을 정수로 변환 (실패 시 null) */
function parsePriceString(price?: string | null): number | null {
  if (!price) return null;
  const cleaned = price.replace(/[^0-9]/g, "");
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/** addToCartUrl 의 price= 쿼리값을 정수로 추출 (없으면 null) */
function parseUrlPrice(url?: string): number | null {
  if (!url) return null;
  const match = url.match(/[?&]price=(\d+)/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

/** addToCartUrl 의 productId= 쿼리값을 문자열로 추출 (없으면 null) */
function parseUrlProductId(url?: string): string | null {
  if (!url) return null;
  const match = url.match(/[?&]productId=(\d+)/);
  return match ? match[1] : null;
}
