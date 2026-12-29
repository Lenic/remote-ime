// reranker.ts 和 worker.ts 之间的消息。

export type ToWorker =
  /** 接在 context 后面，texts 各有多顺；texts 是空的就只把上文先算好 */
  { type: 'score'; id: number; context: string; texts: readonly string[] } | { type: 'memory' };

export type FromWorker =
  | { type: 'ready'; ms: number }
  | { type: 'scores'; id: number; scores: number[] }
  | { type: 'memory'; bytes: number }
  /** 打不开或者算出错了，发完就退出 */
  | { type: 'failed'; message: string };
