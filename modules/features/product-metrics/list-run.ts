/** 지표보기 한 번의 실행. 그 실행의 요청은 모두 이 signal 로 묶인다. */
export type ListRun = { generation: number; signal: AbortSignal };

export type ListRunController = {
  /** 이전 실행을 취소하고 새 실행을 시작한다. */
  start(): ListRun;
  current(): ListRun | null;
  /** 현재 실행을 취소한다. 그 뒤 current() 는 null 이다. */
  abort(): void;
  isCurrent(generation: number): boolean;
};

export function createListRunController(): ListRunController {
  let generation = 0;
  let active: { generation: number; controller: AbortController } | null = null;

  return {
    start() {
      active?.controller.abort();
      generation += 1;
      active = { generation, controller: new AbortController() };
      return { generation, signal: active.controller.signal };
    },
    current() {
      return active
        ? { generation: active.generation, signal: active.controller.signal }
        : null;
    },
    abort() {
      active?.controller.abort();
      active = null;
    },
    isCurrent(target) {
      return active !== null && active.generation === target;
    },
  };
}
