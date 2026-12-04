/** 지표보기 한 번의 실행. 그 실행의 요청은 모두 이 signal 로 묶인다. */
type ListRun = { generation: number; signal: AbortSignal };

export type ListRunController = {
  /** 이전 실행을 취소하고 새 실행을 시작한다. */
  start(): ListRun;
  /**
   * 새 실행을 시작하되 이전 실행의 요청 취소는 abortPrevious() 를 부를 때까지 미룬다.
   * 새 요청을 먼저 큐에 붙인 뒤 취소해야 같은 키워드의 대기 항목(순번·재시도 횟수)을 이어받는다.
   * 이전 실행은 시작 즉시 더 이상 현재 실행이 아니다. abortPrevious() 는 여러 번 불러도 한 번만 취소한다.
   */
  startDeferred(): ListRun & { abortPrevious(): void };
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
      const run = this.startDeferred();
      run.abortPrevious();
      return { generation: run.generation, signal: run.signal };
    },
    startDeferred() {
      const previous = active;
      generation += 1;
      active = { generation, controller: new AbortController() };
      return {
        generation,
        signal: active.controller.signal,
        abortPrevious: () => previous?.controller.abort(),
      };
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
