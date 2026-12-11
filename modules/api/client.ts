import type { WingProxyItem } from "@/types";
import {
  wingQueueClient,
  type WingRequestOptions,
} from "@/modules/api/wing-queue-client";

/**
 * 키워드로 상품 목록 조회(쿠팡윙 요청 큐 경유). 실패(ok:false)면 그 실패 객체를 throw 한다.
 * @param keyword - 검색 키워드
 * @param opts - 재시도 회차 알림·취소 signal
 * @returns 상품 목록
 */
export async function fetchProducts(
  keyword: string,
  opts?: WingRequestOptions,
): Promise<WingProxyItem[]> {
  const response = await wingQueueClient.request(keyword, opts);

  if (!response.ok) {
    throw response;
  }

  return response.data?.items ?? [];
}

/**
 * 단일 상품 정보 조회
 * @param itemId - 옵션 ID
 * @param opts - 재시도 회차 알림·취소 signal
 * @returns 상품 정보
 */
export async function fetchSingleProduct(
  itemId: string,
  opts?: WingRequestOptions,
): Promise<WingProxyItem> {
  const result = await fetchProducts(itemId, opts);
  // 옵션 ID(iid)를 먼저 찾고, 없으면 상품 ID(pid)로 찾는다.
  const matched =
    result.find((r) => String(r.iid) === itemId) ||
    result.find((r) => String(r.pid) === itemId);

  if (!matched) {
    throw {
      code: "EMPTY",
      message: `No product found for id=${itemId}`,
      error: `No product found for id=${itemId}`,
    };
  }

  return matched;
}

/**
 * 전환율 계산
 * @param pv - 페이지뷰
 * @param sales - 판매량
 * @returns 전환율 (백분율)
 */
export function calculateRate(pv?: number, sales?: number): string {
  if (pv && pv > 0 && sales !== undefined && isFinite(sales)) {
    return ((sales / pv) * 100).toFixed(2) + "%";
  }
  return "-";
}

/**
 * 총 매출액 계산
 * @param sales - 판매량
 * @param price - 가격
 * @returns 총 매출액
 */
export function calculateTotalSales(
  sales?: number,
  price?: number
): number | undefined {
  if (
    typeof sales === "number" &&
    typeof price === "number" &&
    isFinite(sales) &&
    isFinite(price)
  ) {
    return sales * price;
  }
  return undefined;
}
