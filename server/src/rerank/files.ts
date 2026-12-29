// 小模型在数据目录里的位置和文件名；pnpm data 装，服务端读。

export const CHARLM_DIR = 'charlm';

export const CHARLM_FILES = {
  /** 改过的模型文件（tools/src/charlm/rewrite.ts） */
  model: 'model.onnx',
  vocab: 'vocab.bin',
  license: 'LICENSE',
  /** 来源、版本、校验值；最后才写，有它就是装好了 */
  info: 'info.json',
} as const;
