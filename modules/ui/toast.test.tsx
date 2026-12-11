import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ErrorToast } from "./toast";

describe("오류 토스트 제목", () => {
  it("그 밖의 오류면 제목이 요청 실패다", () => {
    const html = renderToStaticMarkup(<ErrorToast message="실패" code="RATE_LIMITED" />);

    expect(html).toContain("요청 실패");
  });
});
