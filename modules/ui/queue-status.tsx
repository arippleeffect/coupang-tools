import type { WingQueueStatus } from "@/modules/core/wing-queue-types";

type QueueStatusBoxProps = WingQueueStatus & {
  now: number;
  onStop: () => void;
};

export function shouldShowQueueStatus(
  status: WingQueueStatus,
  now: number,
): boolean {
  return (
    status.pausedUntil !== null &&
    status.pausedUntil > now &&
    status.remaining > 0
  );
}

export function QueueStatusBox({
  pausedUntil,
  remaining,
  waitReason,
  now,
  onStop,
}: QueueStatusBoxProps) {
  const seconds =
    pausedUntil === null ? 0 : Math.max(0, Math.ceil((pausedUntil - now) / 1000));

  return (
    <div
      style={{
        position: "fixed",
        right: 20,
        bottom: 96,
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "10px 14px",
        background: "#fff",
        color: "#222",
        border: "1px solid #ddd",
        borderRadius: 8,
        boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
        fontSize: 13,
        zIndex: 2147483647,
      }}
    >
      <span role="status" aria-live="polite">
        {waitReason === "limit" ? (
          <>
            잠시 후 이어서 요청
            <span aria-hidden="true"> · {seconds}초</span>
          </>
        ) : (
          <>
            요청이 많아 잠시 기다리는 중
            <span aria-hidden="true"> · 남은 대기 {seconds}초</span>
          </>
        )}
        {" · "}남은 요청 {remaining}건
      </span>
      <button type="button" onClick={onStop}>
        중지
      </button>
    </div>
  );
}
