// 段状态机（docs/architecture.md 第 2、3 节，4.3、4.4）：一段未确认的文字，
// 输入是按键和段内操作，输出是每次操作后的完整状态，或者提交 / 取消。
//
//   const seg = new Segment({ createDecoder: () => engine.createDecoder() }, { context: '光标前文字' });
//   seg.key('w'); seg.key('o');          // { type: 'state', state: { units: [{ kind: 'hanzi', text: '我', ... }], ... } }
//   seg.op({ op: 'left' });              // 光标左移，出候选条
//   seg.op({ op: 'commit' });            // { type: 'committed', text: '我', units: [...] }

export { MODEL_WEIGHT, SENTENCES, type Question } from './judge.ts';
export {
  committedContext,
  committedText,
  DEFAULT_SEGMENT_OPTIONS,
  Segment,
  SegmentClosedError,
  type CandidateBar,
  type DeletedWord,
  type Lang,
  type SegmentDeps,
  type SegmentOp,
  type PlainOp,
  type SegmentOpName,
  type SegmentOptions,
  type SegmentResult,
  type SegmentResume,
  type SegmentStart,
  type SegmentState,
  type ChangeHint,
  type Unit,
  type UnitKind,
} from './segment.ts';
export { DEFAULT_END_PUNCT, fullWidth, hasUnclosed, isPunctKey, openQuotes, PAIRS } from './punct.ts';
export { cleanPaste, DEFAULT_PASTE_MARKS, MAX_PASTE_CHARS, pasteLabel, redactState, shownPaste } from './paste.ts';
