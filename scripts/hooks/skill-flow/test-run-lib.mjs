// 從 Bash 事件取出「測試、型別檢查、開 PR」的執行紀錄（#454）。
// 完成檢查用這些紀錄查 implement 工人有沒有跑過測試、先失敗後通過、開過 PR，不採用工人的自述。
// 紀錄只記指令的種類與結果，不記指令全文與輸出內容。
// 不依賴 Claude Code。輸入事件，輸出紀錄清單。
import { splitStatements } from './command-ops.mjs';

// 指令前面可以有環境變數指定與記憶體排程外殼（scripts/heavy.sh <標籤>）。
const WRAP = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:time\s+)?(?:(?:\S*\/)?heavy\.sh\s+\S+\s+)?/;

const TEST_HEAD =
  /^(?:npm\s+(?:run\s+)?test(?::[\w-]+)?|npm\s+run\s+verify(?::[\w-]+)?|(?:npx\s+)?vitest|node\s+(?:\S+\s+)*--test|(?:\S*\/)?(?:verify|pg-test)\.sh)(?=\s|$)/;
const TYPECHECK_HEAD = /^(?:npm\s+run\s+typecheck|(?:npx\s+)?tsc)(?=\s|$)/;
const PR_CREATE = /^gh\s+(?:-R\s+\S+\s+)?pr\s+create(?=\s|$)/;

/** 去掉外殼與 `sh -c '...'`，回傳測試指令的開頭比對結果。 */
function parseStatement(text) {
  let rest = String(text).trim().replace(WRAP, '');
  const wrapped = rest.match(/^(?:ba)?sh\s+-c\s+(['"])([\s\S]*)\1$/);
  if (wrapped) rest = wrapped[2].trim().replace(WRAP, '');
  return { rest, head: rest.match(TEST_HEAD) };
}

const VERIFY_HEAD = /^(?:npm\s+run\s+verify(?::[\w-]+)?|(?:\S*\/)?verify\.sh)$/;

/** 這個陳述是不是 npm run verify（含 verify:full）或 verify.sh。ran=no 只對它生效。 */
export function isVerifyStatement(text) {
  const { head } = parseStatement(text);
  return Boolean(head && VERIFY_HEAD.test(head[0]));
}

/** 把一個陳述分類。回傳 { kind, scope } 或 null。scope 只有 test 有：full 或 partial。 */
export function classifyStatement(text) {
  const { rest, head: t } = parseStatement(text);
  if (PR_CREATE.test(rest)) return { kind: 'pr-create', scope: null };
  if (t) {
    const args = rest.slice(t[0].length).split(/\s+/).filter(Boolean);
    // verify 只跑和改動有關的測試（#1006），所以預設是 partial。完整的三項是 verify:full 或 verify.sh --full。
    if (VERIFY_HEAD.test(t[0])) return { kind: 'test', scope: /verify:full$/.test(t[0]) || args.includes('--full') ? 'full' : 'partial' };
    const partial = args.some((a) => !a.startsWith('-') && a !== 'run');
    return { kind: 'test', scope: partial ? 'partial' : 'full' };
  }
  if (TYPECHECK_HEAD.test(rest)) return { kind: 'typecheck', scope: null };
  return null;
}

function stdoutOf(event) {
  const r = event?.tool_response;
  if (typeof r === 'string') return r;
  if (r && typeof r.stdout === 'string') return r.stdout;
  return null;
}

// verify-local.mjs 印的 `RESULT mode=... ran=no`：這次 verify 沒有跑到任何測試。
const VERIFY_RAN_NO = /^RESULT mode=\S+.*\bran=no\b/m;

// verify 的 `RESULT mode=... 名稱=數字` 那一行：任何一項的數字不是 0，就是失敗。只看這一行，
// 另一行 `RESULT run=… head=…` 的 head 可能以數字開頭，不得拿來判斷。失敗明細可能不含 vitest 的失敗標記，
// 指令接了 `; echo` 或 `| tail` 時結束碼也是 0，所以不能只靠標記與結束碼（origin/dev 會記失敗）。
const RESULT_MODE_LINE = /^RESULT mode=.*$/gm;
function verifyResultFailed(out) {
  for (const line of out.match(RESULT_MODE_LINE) ?? []) {
    for (const m of line.matchAll(/(?:^|\s)[A-Za-z][\w:.-]*=(\d+)(?=\s|$)/g)) if (Number(m[1]) !== 0) return true;
  }
  return false;
}

// 測試輸出裡的失敗標記：vitest 的摘要行、node --test 的 `# fail N` 與終端機格式的 `ℹ fail N`。
const FAIL_MARKERS = [/^\s*Test Files\s.*\bfailed\b/m, /^\s*Tests\s.*\bfailed\b/m, /^# fail [1-9]/m, /^ℹ fail [1-9]/m, /^✖ failing tests:/m];

/**
 * 從 PostToolUse 或 PostToolUseFailure 事件取出紀錄。沒有相關指令時回傳空陣列。
 * 每筆是 { kind, scope, ok }。ok 的判斷：
 * - PostToolUseFailure（指令結束碼不是 0）：false。
 * - PostToolUse：輸出有失敗標記時 false，否則 true。pr-create 一律 true。
 * 失敗先查，只有成功的事件才可能被略過（不記錄），所以任何失敗都不會被略過（#1006）：
 * - 背景執行的測試（run_in_background）：成功的事件不記，因為啟動時就回傳成功，之後失敗不會更新紀錄。
 * - verify 的最後一行 RESULT 寫 ran=no：只略過 verify 那個陳述，同一個指令的其他測試照記。
 */
export function extractRuns(event) {
  if (event?.tool_name !== 'Bash') return [];
  const command = event?.tool_input?.command;
  if (typeof command !== 'string') return [];
  const failed = event.hook_event_name === 'PostToolUseFailure';
  const out = stdoutOf(event);
  const background = event?.tool_input?.run_in_background === true;
  const runs = [];
  for (const st of splitStatements(command)) {
    const c = classifyStatement(st.text);
    if (!c) continue;
    let ok = !failed;
    if (ok && c.kind === 'test' && out !== null && (FAIL_MARKERS.some((re) => re.test(out)) || verifyResultFailed(out))) ok = false;
    if (ok && c.kind === 'test') {
      if (background) continue;
      if (out !== null && VERIFY_RAN_NO.test(out) && isVerifyStatement(st.text)) continue;
    }
    runs.push({ kind: c.kind, scope: c.scope, ok });
  }
  return runs;
}
