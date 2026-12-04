import type { ReactNode } from "react";
import * as ReactDOM from "react-dom/client";
import type { ContentScriptContext } from "#imports";
import type { WingQueueStatus } from "@/modules/core/wing-queue-types";
import { QueueStatusBox, shouldShowQueueStatus } from "@/modules/ui/queue-status";

/** createUi 가 돌려주는 화면 핸들. 만들어진 시점에 이미 화면에 붙어 있다. */
export type QueueStatusUi = {
  render(element: ReactNode): void;
  remove(): void;
};

type QueueStatusClient = {
  subscribeStatus(fn: (status: WingQueueStatus) => void): () => void;
  cancelAll(): void;
};

export type MountQueueStatusOptions = {
  ctx: ContentScriptContext;
  client: QueueStatusClient;
  createUi?: (ctx: ContentScriptContext) => Promise<QueueStatusUi>;
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
  now?: () => number;
};

/** 기존 토스트(bottom: 20px) 위에 띄우는 shadow root overlay. */
async function createQueueStatusUi(
  ctx: ContentScriptContext,
): Promise<QueueStatusUi> {
  let root: ReactDOM.Root | null = null;
  const ui = await createShadowRootUi(ctx, {
    anchor: "body",
    name: "ct-queue-status",
    position: "overlay",
    onMount(container) {
      root = ReactDOM.createRoot(container);
      return root;
    },
    onRemove(mounted) {
      mounted?.unmount();
      root = null;
    },
  });
  ui.mount();
  return {
    render: (element) => root?.render(element),
    remove: () => ui.remove(),
  };
}

export function mountQueueStatus({
  ctx,
  client,
  createUi = createQueueStatusUi,
  setInterval: setTimer = setInterval,
  clearInterval: clearTimer = clearInterval,
  now = Date.now,
}: MountQueueStatusOptions): () => void {
  let latest: WingQueueStatus = { pausedUntil: null, remaining: 0 };
  let ui: QueueStatusUi | null = null;
  let creating = false;
  let disposed = false;
  let previousFocus: Element | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stopTimer = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const hide = () => {
    stopTimer();
    ui?.remove();
    ui = null;
  };

  const handleStop = () => {
    const restore = previousFocus;
    const focusMoved = document.activeElement !== restore;
    client.cancelAll();
    if (
      focusMoved &&
      restore instanceof HTMLElement &&
      restore.isConnected &&
      restore !== document.body
    ) {
      restore.focus();
    }
  };

  const evaluate = () => {
    if (disposed) return;
    const current = now();
    if (!shouldShowQueueStatus(latest, current)) {
      hide();
      return;
    }
    if (timer === null) timer = setTimer(evaluate, 1000);
    if (ui) {
      ui.render(
        <QueueStatusBox
          pausedUntil={latest.pausedUntil}
          remaining={latest.remaining}
          waitReason={latest.waitReason}
          now={current}
          onStop={handleStop}
        />,
      );
      return;
    }
    if (creating) return;
    creating = true;
    previousFocus = document.activeElement;
    createUi(ctx).then(
      (created) => {
        creating = false;
        if (disposed) {
          created.remove();
          return;
        }
        ui = created;
        evaluate();
      },
      () => {
        creating = false;
      },
    );
  };

  const unsubscribe = client.subscribeStatus((status) => {
    latest = status;
    evaluate();
  });

  return () => {
    disposed = true;
    unsubscribe();
    hide();
  };
}
