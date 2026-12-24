// 上線前試跑用的檢查模組（#667）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/trial-check-s1-02.mjs
// 試跑只交給檢查「輸出工具表有 S1-02 的工具」的呼叫，與正式的 tool-gate.mjs 一致。
import { createDiagramSourceCheck } from './diagram-source-checks.mjs';
import { findOutputTool } from './tool-gate.mjs';

const inner = createDiagramSourceCheck();

const check = {
  id: inner.id,
  evaluate: (event, ctx) => {
    if (!findOutputTool(ctx?.map, event?.tool_name)?.checks?.includes(inner.id)) return { violation: false, reason: 'not-applicable' };
    return inner.evaluate(event, ctx);
  },
};

export default check;
