// S2-11（#1365）：執行 shadcn 之前，只准專案固定的版本與清單內的子指令。
// 判斷在 shadcn-guard.mjs。這裡把它包成 runCheck 要的檢查：狀態、出錯放行、判斷紀錄都由 runCheck 處理。
// 指令不含 shadcn 時 runCheck 不會被呼叫（checkpoint-gate.mjs 先用 mentionsShadcn 判斷），所以其他指令不多花時間，也不留紀錄。
// 不依賴 Claude Code。
import { CHECK_ID, checkShadcn } from './shadcn-guard.mjs';
import { defaultRoot } from './lib.mjs';

export { CHECK_ID, mentionsShadcn } from './shadcn-guard.mjs';

const shadcnCheck = {
  id: CHECK_ID,
  evaluate(event, ctx) {
    const command = event?.tool_name === 'Bash' ? event.tool_input?.command : null;
    const r = checkShadcn(command, { cwd: event?.cwd || process.cwd(), rootDir: defaultRoot(ctx?.env ?? process.env) });
    if (r.kind === 'block') return { violation: true, reason: r.reason, message: r.message };
    return { violation: false, reason: r.kind === 'allow' ? 'shadcn-allowed' : 'text-only' };
  },
};

export default shadcnCheck;
