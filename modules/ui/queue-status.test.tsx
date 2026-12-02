import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueueStatusBox, shouldShowQueueStatus } from "./queue-status";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = 1_000_000;
let root: Root | null = null;
let container: HTMLElement | null = null;

function render(props: Parameters<typeof QueueStatusBox>[0]) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(<QueueStatusBox {...props} />);
  });
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("QueueStatusBox", () => {
  it("남은 대기 초와 남은 요청 건수를 보이고 [중지] 클릭 시 onStop 을 1번 부른다", () => {
    const onStop = vi.fn();
    const el = render({ pausedUntil: NOW + 15_000, remaining: 3, now: NOW, onStop });

    const status = el.querySelector('[role="status"]')!;
    expect(status.textContent).toContain("요청이 많아 잠시 기다리는 중");
    expect(status.textContent).toContain("남은 대기 15초");
    expect(status.textContent).toContain("남은 요청 3건");

    const button = Array.from(el.querySelectorAll("button")).find(
      (b) => b.textContent === "중지",
    )!;
    act(() => button.click());
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("컨테이너는 role=status, aria-live=polite 이고 [중지]는 button 역할이다", () => {
    const el = render({ pausedUntil: NOW + 1_000, remaining: 1, now: NOW, onStop: vi.fn() });

    expect(el.querySelector('[role="status"]')!.getAttribute("aria-live")).toBe("polite");
    const button = el.querySelector("button")!;
    expect(button.textContent).toBe("중지");
    expect(button.getAttribute("type")).toBe("button");
  });

  it("대기 시간이 지났으면 남은 대기 0초로 보인다", () => {
    const el = render({ pausedUntil: NOW - 500, remaining: 2, now: NOW, onStop: vi.fn() });
    expect(el.querySelector('[role="status"]')!.textContent).toContain("남은 대기 0초");
  });

  it("한도를 지키려는 대기면 막힘 대기와 다른 문구로 남은 초와 남은 요청을 보인다", () => {
    const el = render({ pausedUntil: NOW + 12_000, remaining: 4, waitReason: "limit", now: NOW, onStop: vi.fn() });

    const text = el.querySelector('[role="status"]')!.textContent;

    expect({
      limit: text?.includes("잠시 후 이어서 요청"),
      seconds: text?.includes("12초"),
      remaining: text?.includes("남은 요청 4건"),
      blockedText: text?.includes("요청이 많아"),
    }).toEqual({ limit: true, seconds: true, remaining: true, blockedText: false });
  });

  it("pausedUntil 이 null 이어도 남은 대기 0초로 보인다", () => {
    const el = render({ pausedUntil: null, remaining: 2, now: NOW, onStop: vi.fn() });
    expect(el.querySelector('[role="status"]')!.textContent).toContain("남은 대기 0초");
  });

  it("초가 바뀌는 카운트다운은 스크린리더에서 숨기고, 라이브 영역의 읽히는 문구는 초가 바뀌어도 같다", () => {
    const spoken = (now: number) => {
      const el = render({ pausedUntil: NOW + 15_000, remaining: 3, now, onStop: vi.fn() });
      const status = el.querySelector('[role="status"]')!;
      const clone = status.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
      const text = clone.textContent;
      const visible = status.textContent;
      act(() => root?.unmount());
      container?.remove();
      return { text, visible };
    };

    const first = spoken(NOW);
    const second = spoken(NOW + 1_000);

    expect(first.text).toBe(second.text);
    expect(first.text).toContain("요청이 많아 잠시 기다리는 중");
    expect(first.text).toContain("남은 요청 3건");
    expect(first.text).not.toContain("초");
    expect(first.visible).toContain("남은 대기 15초");
    expect(second.visible).toContain("남은 대기 14초");
  });

  it("[중지] 버튼은 라이브 영역 밖에 있다", () => {
    const el = render({ pausedUntil: NOW + 1_000, remaining: 1, now: NOW, onStop: vi.fn() });
    expect(el.querySelector('[role="status"] button')).toBeNull();
    expect(el.querySelector("button")).not.toBeNull();
  });
});

describe("shouldShowQueueStatus", () => {
  it("대기 중이고 남은 요청이 있으면 true", () => {
    expect(shouldShowQueueStatus({ pausedUntil: NOW + 1, remaining: 1 }, NOW)).toBe(true);
  });

  it("remaining 0 · pausedUntil null · 지난 시각이면 false", () => {
    expect(shouldShowQueueStatus({ pausedUntil: NOW + 5_000, remaining: 0 }, NOW)).toBe(false);
    expect(shouldShowQueueStatus({ pausedUntil: null, remaining: 3 }, NOW)).toBe(false);
    expect(shouldShowQueueStatus({ pausedUntil: NOW, remaining: 3 }, NOW)).toBe(false);
    expect(shouldShowQueueStatus({ pausedUntil: NOW - 1, remaining: 3 }, NOW)).toBe(false);
  });
});
