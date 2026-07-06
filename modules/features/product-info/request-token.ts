/**
 * 상세 상품 정보 in-flight 요청의 스테일 가드용 요청 토큰 컨트롤러.
 *
 * 규칙:
 * - fetchAndInjectProductInfo 진입마다 next() 로 토큰을 올려 캡처한다.
 * - soft-nav(hashchange/popstate/MutationObserver/reMount)로 다른 상품 요청이
 *   시작되면 이전 요청 토큰은 더 이상 최신이 아니다.
 * - await 이후 주입 직전에 isLatest(token) 로 확인해, 늦게 도착한 이전 상품의
 *   응답이 현재 화면에 다른 상품의 재무 수치를 오표시하지 못하게 한다.
 */
export class RequestTokenController {
  private token = 0;

  /** 새 요청 시작: 토큰을 올려 캡처한다. 이전 in-flight 요청은 스테일이 된다. */
  next(): number {
    this.token += 1;
    return this.token;
  }

  /**
   * soft-nav 감지 즉시 현재 토큰을 무효화한다.
   * 이전 in-flight 요청은 곧바로 스테일이 되고, 다음 next() 가 새 유효 토큰을 발급한다.
   * (license 체인/getIdFromLocationAsync 등 async gap 동안 도착하는 이전 상품의
   *  응답이 isLatest 가드를 통과해 현재 화면에 오표시되는 것을 막기 위함)
   */
  invalidate(): void {
    this.token += 1;
  }

  /** 캡처한 토큰이 최신이면 결과 유효(스테일 아님). */
  isLatest(token: number): boolean {
    return token === this.token;
  }
}
