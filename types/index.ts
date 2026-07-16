export enum MESSAGE_TYPE {
  VIEW_PRODUCT_METRICS = "VIEW_PRODUCT_METRICS",
  GET_PRODUCT = "GET_PRODUCT",
  EXCEL_DOWNLOAD_BANNER_INIT = "EXCEL_DOWNLOAD_BANNER_INIT",
  PCID_INIT = "PCID_INIT",
  LICENSE_CHECK = "LICENSE_CHECK",
  LICENSE_ACTIVATE = "LICENSE_ACTIVATE",
  LICENSE_DEACTIVATE = "LICENSE_DEACTIVATE",
  LICENSE_VALIDATE = "LICENSE_VALIDATE",
  LICENSE_INVALID = "LICENSE_INVALID",
}

export type GetProductMetricsMsg = {
  type: string;
  productIds?: string[];
  productId?: string | number;
};

export type GetProductMsg = {
  type: string;
  keyword: string | number;
};

export type PreMatchingSearchResponse = {
  nextSearchPage: number;
  result: {
    attributeTypes: string | null;
    brandName: string | null;
    categoryId: number;
    deliveryMethod: string;
    displayCategoryInfo: {
      categoryHierarchy: string;
      leafCategoryCode: number;
      rootCategoryCode: number;
    }[];
    imagePath: string;
    itemCountOfProduct: number;
    itemId: number;
    itemName: string;
    manufacture: string;
    matchType: string | null;
    matchingResultId: null;
    productId: number;
    productName: string;
    pvLast28Day: number;
    rating: number;
    ratingCount: number;
    salePrice: number;
    salesLast28d: number;
    sponsored: null;
    vendorItemId: number;
  }[];
  hasNext: true;
};

export enum COUPANG_COOKIE_KEY {
  XSRF_TOKEN = "XSRF-TOKEN",
}

export type MessageResponse<T> = {
  ok: boolean;
  status?: number;
  data?: T;
  error?: string;
  message?: string;
};

type ProductStatus = "LOADING" | "COMPLETE" | "FAIL" | "EMPTY";
export type ProductType = "NORMAL" | "AD";
export type QuantityInfoPrice = {
  salePrice: string;
  i18nSalePrice?: { amount: string };
};

export type QuantityInfoItemInfo = {
  itemId: number;
  productId: number;
  vendorItemId: number;
};

export type QuantityInfoOptionItem = {
  itemId: number;
  vendorItemId: number;
  finalPrice: string;
  productUrl?: string;
  title?: string;
  itemName?: string;
  optionItemName?: string;
  itemBasicInfo?: { itemName?: string };
};

export type QuantityInfoDetailItem = {
  action?: {
    event?: { url?: string };
  };
  priceInfo?: {
    finalPrice: string;
    finalUnitPrice?: string;
  };
  itemBasicInfo?: {
    itemId?: number;
    itemName?: string;
    vendorItemId?: number;
  };
  stockInfo?: {
    soldOut?: boolean;
  };
  itemId?: number;
  vendorItemId?: number;
  productUrl?: string;
};

export type QuantityInfoResponse = {
  price: QuantityInfoPrice;
  moduleData?: {
    itemInfo?: QuantityInfoItemInfo;
    viewType?: string;
    optionList?: QuantityInfoOptionItem[];
    items?: QuantityInfoDetailItem[];
  }[];
};

export type OptionPriceInfo = {
  itemId: number;
  vendorItemId: number;
  salePrice: number;
  productUrl: string;
  optionName?: string;
};

export type PriceValidationResult = {
  hasPriceDifference: boolean;
  options: OptionPriceInfo[];
  lowestPrice: number;
  lowestItemId: number;
  apiPrice: number;
};

// __next_f(RSC flight data) 전용 옵션가 타입. quantity-info API 형인 OptionPriceInfo 와 별개다.
export type OptionPrice = {
  itemId: number;
  vendorItemId: number;
  salePrice: number;
  couponPrice: number;
  finalPrice?: number;
  soldOut: boolean;
  optionName?: string;
};

export type PriceComparison = {
  allSalePriceEqual: boolean;
  allCouponPriceEqual: boolean;
  calculable: boolean;
  options: OptionPrice[];
};

type ProductData = {
  brandName: string;
  pv: number;
  sales: number;
  totalSales?: number;
  rate: string;
  priceValidation?: PriceValidationResult;
};
export type ProductState = {
  dataId: string;
  productName: string;
  productId: string;
  itemId?: string;
  vendorItemId?: string;
  status: ProductStatus;
  type: ProductType;
  listCardPrice?: number;
  data?: ProductData;
  // 429 재시도 대기 중 로딩 카드에 "재시도 중 (n/5)" 표시용 회차 (1..maxRetries)
  retryAttempt?: number;
};

export type CoupangProduct = {
  productId: number;
  productName: string;
  brandName: string;
  itemId: number;
  itemName: string;
  displayCategoryInfo: {
    leafCategoryCode: number;
    rootCategoryCode: number;
    categoryHierarchy: string;
  }[];
  manufacture: string;
  categoryId: number;
  itemCountOfProduct: number;
  imagePath: string;
  matchType: string | null;
  salePrice: number;
  vendorItemId: number;
  ratingCount: number;
  rating: number;
  sponsored: string | null;
  matchingResultId: string | null;
  pvLast28Day: number;
  salesLast28d: number;
  deliveryMethod: string;
  attributeTypes: string | null;
};

export type LicenseStatus = "ACTIVE" | "INACTIVE" | "EXPIRED" | "INVALID" | "SUSPENDED";

export type LicenseSystem = "A" | "B";

export type LicenseInfo = {
  identifier: string;
  system: LicenseSystem;
  activationToken: string;
  status: LicenseStatus;
  activatedAt?: string;
};

export type LicenseActivateRequest = {
  identifier: string;
  licenseKey: string;
  deviceId: string;
  confirm?: boolean;
};

export type LicenseActivateResponse = {
  ok: boolean;
  license?: LicenseInfo;
  message?: string;
  error?: string;
  reason?: LicenseCheckResult["reason"];
  deviceChangeCount?: number;
  maxAllowed?: number;
  warning?: {
    type: string;
    message: string;
    deviceChangeCount: number;
    maxAllowed: number;
  };
};

export type LicenseDeactivateRequest = {
  activationToken: string;
  deviceId: string;
  system: LicenseSystem;
};

export type LicenseDeactivateResponse = {
  ok: boolean;
  message?: string;
  error?: string;
};

export type LicenseCheckResult = {
  valid: boolean;
  reason?: "SUSPENDED" | "INACTIVE" | "DEVICE_MISMATCH" | "NOT_FOUND" | "INVALID_REQUEST" | "INTERNAL_ERROR";
  message?: string;
};
