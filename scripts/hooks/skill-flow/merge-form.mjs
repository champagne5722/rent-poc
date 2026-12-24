// 合併指令的寫法檢查（#1364 第 3 輪，歸 S2-10）。
// 為什麼：合併閘門要查「這個指令合併哪一張 PR」。想看懂各種寫法（變數、迴圈、xargs、bash -c、gh api）會一直漏。
// 所以只准一種寫法，其他一律擋下，不查 GitHub，訊息給出可以照抄的寫法：
//   一個指令裡剛好一個 `gh pr merge`，編號直接寫數字或 PR 網址，`-R` 沒寫或寫明 owner/repo，前後可以有其他不是合併的指令。
// 判斷「真的是合併指令」用 shell-text 的 shellWords 看實際執行的程式與參數，不用正規式比對整段文字。
// 所以 echo、grep、多行 commit 訊息、heredoc、單引號字串裡提到的 gh pr merge 都不是合併。
// 不依賴 Claude Code。
import { splitStatements } from './command-ops.mjs';
import { ASSIGN_WORD, BLOCK_LEADERS, argsOf, commandName, rawOf, shellWords } from './shell-text.mjs';

/** 旗標後面的下一個字是值的那些（取自 gh pr merge 的說明）。 */
const VALUE_FLAGS = new Set(['-R', '--repo', '-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit']);
/** 複合結構的開頭與結尾字。陳述以它們開頭，表示這個陳述在迴圈、條件、函式或群組裡。 */
const COMPOUND_WORDS = new Set([...BLOCK_LEADERS, 'if', 'while', 'until', 'for', 'select', 'case', 'function', 'fi', 'done', 'esac', '}', '[[']);
/** 會把另一個指令當參數執行的程式。裡面有合併就是包裝過的合併。 */
const WRAPPERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'eval', 'xargs', 'find', 'parallel', 'env', 'command', 'exec', 'sudo', 'nohup', 'time', 'timeout', 'nice', 'watch', 'setsid', 'stdbuf', 'script']);
const PR_MERGE_TEXT = /\bgh\s+pr\s+merge\b/;
const API_MERGE_TEXT = /\bgh\s+api\b[^;&|\n]*\/pulls\/[^\s/]+\/merge\b/;
const API_PATH = /\/pulls\/[^\s/]+\/merge\b/;
const URL_SELECTOR = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+(?:[/?#]\S*)?$/;
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;

const COPY = 'gh pr merge <編號> --auto --merge --subject "合併 #<票號>：<摘要>（PR <編號>）"';

function violation(reason, why) {
  return {
    kind: 'violation',
    reason,
    message: [
      `合併被擋下（S2-10 寫法檢查）：${why}`,
      '合併指令只准一種寫法：一個指令裡剛好一個 `gh pr merge`，編號直接寫數字或 PR 網址，`-R` 沒寫或寫明 owner/repo，前後可以有其他不是合併的指令。',
      '可以直接照抄（一次一張）：',
      `  ${COPY}`,
      '不准：沒寫編號、分支名稱、變數（含前面指定過的 `N=5`）、命令替換、`gh api …/merge`、一個指令兩個以上的合併、`for`／`while`／`until`／`if`／`case`／函式／子殼層裡的合併、`xargs gh pr merge`、`bash -c`／`sh -c`／`eval` 裡的合併。',
      '使用者在提示寫 `[skip-flow]` 時，得放行這一次合併。',
    ].join('\n'),
  };
}

const literal = (word) => (word?.parts ?? []).every((p) => p.text !== undefined);
const text = (word) => rawOf(word);

/** 去掉開頭的環境變數指定與區塊前綴（then、do、if…），回傳 { rest, lead }。lead 是 true 表示陳述以區塊前綴開頭。 */
function stripLeading(args) {
  let i = 0;
  let lead = false;
  while (i < args.length) {
    const w = text(args[i]);
    if (ASSIGN_WORD.test(w) && literal(args[i])) i += 1;
    else if (COMPOUND_WORDS.has(w)) {
      lead = true;
      i += 1;
    } else break;
  }
  return { rest: args.slice(i), lead };
}

/** 開啟複合結構的字與關閉它的字。陳述以它們開頭時，後面的陳述在結構裡面，直到關閉。 */
const OPENERS = new Set(['if', 'for', 'while', 'until', 'select', 'case', '{']);
const CLOSERS = new Set(['fi', 'done', 'esac', '}']);

/**
 * 一個陳述裡的合併相關內容。回傳 { kind: 'merge'|'disabled'|'api'|'wrapped'|'substitution'|null, rest, inside, first }。
 * inside：這個陳述在迴圈、條件、函式、群組、子殼層或命令替換裡（depth 是前面開啟還沒關閉的結構數量）。
 */
function inspectStatement(st, prev, depth) {
  const words = shellWords(st.text);
  const { rest, lead } = stripLeading(argsOf(words));
  const first = text(argsOf(words).find((w) => !(ASSIGN_WORD.test(text(w)) && literal(w))) ?? { parts: [] });
  const inside = depth > 0 || lead || st.inParen || Boolean(prev?.cut);
  const out = { kind: null, rest, inside, first };
  // 命令替換或反引號裡的合併：字裡的 $( ) 或反引號部分，單獨拿來檢查有合併。
  // 只是文字提到（多行 commit 訊息、heredoc 的內文）時，裡面的陳述切得出來不是合併，不算。
  const hasSubstitutedMerge = (word) =>
    (word.parts ?? []).some((p) => {
      const inner = p.sub !== undefined ? p.sub : typeof p.raw === 'string' && p.raw.startsWith('`') ? p.raw.slice(1, -1) : null;
      return inner !== null && inner.includes('merge') && checkMergeForm(inner).kind !== 'none';
    });
  if (words.some((w) => w.parts && hasSubstitutedMerge(w))) return { ...out, kind: 'substitution', inside: true };
  if (rest.length === 0) return out;
  let prog = commandName(rest[0]);
  let tokens = rest.map(text);
  // 函式定義與群組（`function f { gh pr merge 5; }`）：gh 前面是 { 或 (，不是第一個字
  const open = tokens.findIndex((t, i) => i > 0 && commandName({ parts: [{ text: t }] }) === 'gh' && tokens[i + 1] === 'pr' && tokens[i + 2] === 'merge' && (tokens[i - 1] === '{' || tokens[i - 1] === '('));
  if (open > 0) {
    out.inside = true;
    out.rest = rest.slice(open);
    prog = 'gh';
    tokens = out.rest.map(text);
  }
  if (prog === 'gh') {
    if (tokens[1] === 'pr' && tokens[2] === 'merge') return { ...out, kind: tokens.includes('--disable-auto') ? 'disabled' : 'merge' };
    if (tokens.some((t, i) => t === 'pr' && tokens[i + 1] === 'merge')) return { ...out, kind: tokens.includes('--disable-auto') ? 'disabled' : 'merge', odd: true };
    if (tokens[1] === 'api' && tokens.some((t) => API_PATH.test(t)) && tokens.some((t, i) => (/^(?:-X|--method)$/i.test(t) && /^PUT$/i.test(tokens[i + 1] ?? '')) || /^(?:-XPUT|--method=PUT|-X=PUT)$/i.test(t))) return { ...out, kind: 'api' };
    return out;
  }
  if (WRAPPERS.has(prog)) {
    const nested = tokens.slice(1).join(' ');
    if (API_MERGE_TEXT.test(nested)) return { ...out, kind: 'wrapped' };
    if (PR_MERGE_TEXT.test(nested) && !nested.includes('--disable-auto')) return { ...out, kind: 'wrapped' };
  }
  return out;
}

/** gh pr merge 的參數（merge 之後的字）。回傳 { positionals, repo, auto }。 */
function mergeArguments(words) {
  const positionals = [];
  let repo = null;
  let auto = false;
  for (let i = 0; i < words.length; i += 1) {
    const t = text(words[i]);
    if (t.startsWith('-')) {
      const eq = t.indexOf('=');
      const flag = eq > 0 ? t.slice(0, eq) : t;
      if (flag === '--auto') auto = true;
      if (eq > 0) {
        if (flag === '-R' || flag === '--repo') repo = { value: t.slice(eq + 1), literal: literal(words[i]) };
      } else if (VALUE_FLAGS.has(t)) {
        if (t === '-R' || t === '--repo') repo = { value: words[i + 1] ? text(words[i + 1]) : '', literal: words[i + 1] ? literal(words[i + 1]) : false };
        i += 1;
      }
    } else positionals.push({ value: t, literal: literal(words[i]) });
  }
  return { positionals, repo, auto };
}

/**
 * 檢查一個指令的合併寫法。回傳：
 *   { kind: 'none' }                                   指令沒有合併（沒有 gh pr merge、只有文字提到、--disable-auto）
 *   { kind: 'merge', selector, repo, auto, text }      准許的寫法。selector 是數字或 PR 網址，repo 是 owner/repo 或 null
 *   { kind: 'violation', reason, message }             寫法不准許。原因代號 merge-form-selector、-repo、-api、-multiple、-compound、-wrapped
 */
export function checkMergeForm(command) {
  const source = String(command ?? '');
  let statements;
  try {
    statements = splitStatements(source);
  } catch {
    return /gh\s+(?:pr\s+merge|api)\b/.test(source) ? violation('merge-form-compound', '指令切不開，程式無法確認合併的寫法。') : { kind: 'none' };
  }
  const found = [];
  let depth = 0;
  statements.forEach((st, i) => {
    let r;
    try {
      r = inspectStatement(st, statements[i - 1], depth);
    } catch {
      return;
    }
    if (OPENERS.has(r.first)) depth += 1;
    else if (CLOSERS.has(r.first)) depth = Math.max(0, depth - 1);
    if (r.kind && r.kind !== 'disabled') found.push(r);
  });
  if (found.length === 0) return { kind: 'none' };
  if (found.some((f) => f.kind === 'wrapped')) return violation('merge-form-wrapped', '合併寫在 `xargs`、`bash -c`、`sh -c`、`eval` 或其他包裝裡，程式看不出它合併哪一張 PR。');
  if (found.some((f) => f.kind === 'api')) return violation('merge-form-api', '用 `gh api …/merge` 合併，程式不接受這種寫法。');
  if (found.some((f) => f.inside || f.kind === 'substitution')) return violation('merge-form-compound', '合併寫在 `for`／`while`／`until`／`if`／`case`／函式／子殼層／命令替換裡，程式無法確認它合併哪一張 PR、合併幾次。');
  if (found.length > 1) return violation('merge-form-multiple', `這個指令有 ${found.length} 個合併。`);
  const only = found[0];
  if (only.odd) return violation('merge-form-selector', '`gh pr merge` 前面有其他旗標，程式無法取得編號。');
  const { positionals, repo, auto } = mergeArguments(only.rest.slice(3));
  if (positionals.length !== 1) return violation('merge-form-selector', positionals.length === 0 ? '沒有寫 PR 編號。' : '寫了不只一個編號。');
  const selector = positionals[0];
  const url = selector.value.match(URL_SELECTOR);
  if (!selector.literal || !(/^\d+$/.test(selector.value) || url)) {
    return violation('merge-form-selector', selector.literal ? `PR 編號寫成 \`${selector.value.slice(0, 40)}\`，不是數字或 PR 網址。` : 'PR 編號是變數或命令替換，程式算不出來。');
  }
  if (repo && !(repo.literal && REPO_NAME.test(repo.value))) return violation('merge-form-repo', '`-R` 的值不是寫明的 owner/repo。');
  return { kind: 'merge', selector: selector.value, repo: url ? url[1] : repo ? repo.value : null, auto, text: only.rest.map(text).join(' ') };
}

/**
 * 從一個陳述取出 { selector, repo, auto }，不驗證（merge-check 的 parseMergeTarget 用）。
 * 用 shellWords 切字，所以 `--subject="合併 1364 修正" 1365` 取到 1365。找不到 gh pr merge 時回傳 null。
 */
export function parseMergeStatement(statement) {
  const { rest } = stripLeading(argsOf(shellWords(statement)));
  const tokens = rest.map(text);
  const at = tokens.findIndex((t, i) => t === 'merge' && tokens[i - 1] === 'pr');
  if (at < 0) return null;
  const { positionals, repo, auto } = mergeArguments(rest.slice(at + 1));
  return { selector: positionals[0]?.value ?? null, repo: repo?.value || null, auto };
}
