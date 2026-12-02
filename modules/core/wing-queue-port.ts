import { createKeepAlive, type KeepAliveDeps } from "./keep-alive";
import type { WingQueue } from "./wing-queue";
import {
  WING_QUEUE_PORT_NAME,
  type WingClientMessage,
  type WingHostMessage,
} from "./wing-queue-types";

/** background 쪽 포트 꼴(browser.runtime.Port 의 필요한 부분만) */
export type WingQueueHostPort = {
  name: string;
  sender?: { tab?: { id?: number } };
  postMessage(msg: WingHostMessage): void;
  disconnect(): void;
  onMessage: {
    addListener(fn: (msg: WingClientMessage) => void): void;
    removeListener(fn: (msg: WingClientMessage) => void): void;
  };
  onDisconnect: {
    addListener(fn: () => void): void;
    removeListener(fn: () => void): void;
  };
};

/**
 * 포트 하나를 큐의 owner 하나로 잇는다. 큐 내부 entryId 는 밖으로 내보내지 않고 clientReqId 만 쓴다.
 */
export function bindWingQueuePort(
  queue: WingQueue,
  port: WingQueueHostPort,
  owner: string,
  workerEpoch: string,
): void {
  let closed = false;

  /** 전송 실패 시 끊김 처리는 마이크로태스크로 미룬다 — 큐 콜백 안에서 removeOwner 가 다시 불리지 않게. */
  const safePost = (msg: WingHostMessage): boolean => {
    if (closed) return false;
    try {
      port.postMessage(msg);
      return true;
    } catch {
      queueMicrotask(() => {
        if (closed) return;
        try {
          port.disconnect();
        } catch {
          // 이미 끊긴 포트일 수 있다.
        }
        handleDisconnect();
      });
      return false;
    }
  };

  const unsubscribeStatus = queue.subscribeStatus((changedOwner) => {
    if (changedOwner !== owner) return;
    safePost({ type: "STATUS", ...queue.getStatus(owner) });
  });

  const handleMessage = (msg: WingClientMessage) => {
    if (closed) return;
    switch (msg?.type) {
      case "ENQUEUE": {
        const { clientReqId } = msg;
        queue.enqueue(owner, clientReqId, msg.keyword, {
          onAttempt: (attempt) => {
            safePost({ type: "ATTEMPT", clientReqId, attempt });
          },
          onSettle: (result) => {
            safePost({ type: "RESULT", clientReqId, result });
          },
        });
        return;
      }
      case "CANCEL":
        queue.cancel(owner, msg.clientReqIds);
        return;
      case "PING":
        safePost({
          type: "PONG",
          seq: msg.seq,
          workerEpoch,
          pending: queue.getPendingReqIds(owner),
        });
        return;
    }
  };

  function handleDisconnect() {
    if (closed) return;
    closed = true;
    unsubscribeStatus();
    port.onMessage.removeListener(handleMessage);
    port.onDisconnect.removeListener(handleDisconnect);
    queue.removeOwner(owner);
  }

  port.onMessage.addListener(handleMessage);
  port.onDisconnect.addListener(handleDisconnect);
}

export type WingQueueHostDeps = {
  queue: WingQueue;
  /** SW 가 시작될 때 만든 값. content 는 PONG 의 이 값이 바뀌면 SW 재시작으로 본다. */
  workerEpoch: string;
  keepAlive: Omit<KeepAliveDeps, "subscribeWorkState">;
};

/** 모든 wing-queue 포트가 큐 하나를 공유하도록 조립한다. */
export function createWingQueueHost({ queue, workerEpoch, keepAlive }: WingQueueHostDeps) {
  createKeepAlive({ subscribeWorkState: queue.subscribeWorkState, ...keepAlive });
  let portSeq = 0;
  return {
    onConnect: (port: WingQueueHostPort) => {
      if (port.name !== WING_QUEUE_PORT_NAME) return;
      portSeq += 1;
      const owner = `tab:${port.sender?.tab?.id ?? "none"}:${portSeq}`;
      bindWingQueuePort(queue, port, owner, workerEpoch);
    },
  };
}
