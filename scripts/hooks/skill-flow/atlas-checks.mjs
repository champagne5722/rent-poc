// S1-08、S1-09、S1-10：圖的答案與設計圖冊（#666，規格 #658「第一段：圖與設計圖冊」）。
// S1-08：定案留言必須有一行記下圖的答案與使用者原話。關票之前查。
// S1-09：答「畫，放圖冊」的票，圖冊目錄必須有一列的「依據」含這張票。關票之前查。
// S1-10：圖冊目錄每一列，「依據」的票必須有一筆「畫，放圖冊」的答案。改目錄的提交之前查。
// 不依賴 Claude Code。每道檢查是 { id, evaluate }，交給 runCheck。GitHub 查詢與目錄讀取可注入，測試不連線。
import fs from 'node:fs';
import path from 'node:path';
import { GithubUnavailable, REPO, ghJson, git } from './gh-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { isGitCommit } from './protected-files.mjs';

export { REPO, git };
export const ATLAS_README = 'docs/design-atlas/README.md';
export const DECISION_MARKER = '【定案】';

/** 圖的答案有三種。key 是程式用的代號，label 是寫在留言裡的字。 */
export const ANSWERS = [
  { key: 'draw-no-atlas', label: '畫，不放圖冊' },
  { key: 'draw-atlas', label: '畫，放圖冊' },
  { key: 'none', label: '不畫' },
];
const ANSWER_LINE = /^[\s>*\-+]*(?:\*\*)?圖的答案(?:\*\*)?\s*[:：]\s*(?:\*\*)?(.*)$/;
const QUOTE = /[「『“"]([^」』”"]+)[」』”"]/;

/**
 * 解析一行。回傳 { answer, quote }，不合格式時回傳 null。
 * 格式：`圖的答案：<三種答案之一>。使用者原話：「<原話>」`。原話必須有內容。
 */
export function parseAnswerLine(line) {
  const m = String(line).match(ANSWER_LINE);
  if (!m) return null;
  const rest = m[1].replace(/,/g, '，').trimStart();
  const found = ANSWERS.find((a) => rest.startsWith(a.label));
  if (!found) return null;
  const quote = rest.slice(found.label.length).match(QUOTE)?.[1]?.trim();
  return quote ? { answer: found.key, quote } : null;
}

/** 留言是不是定案留言。 */
export const isDecisionComment = (c) => typeof c?.body === 'string' && c.body.trimStart().startsWith(DECISION_MARKER);

/** 只補記答案的固定句（整行，開頭可有清單符號）。 */
const ANSWER_ONLY_LINE = /^[\s>*\-+]*這則留言只補記，不改任何決定。?\s*$/;
const BASIS_HEADING = /^#{1,6}\s*依據\s*$/;
const ANY_HEADING = /^#{1,6}\s/;
const EMPTY_LINE = /^[\s>*\-+]*$/;

/**
 * 定案留言是不是「只補記答案、沒有改決定」（#658）。
 * 留言只能有四樣內容。
 * 一是以【定案】開頭的標題行。
 * 二是一行合格的答案行，格式同 S1-08。
 * 三是一行固定句「這則留言只補記，不改任何決定。」，可以寫在清單項目裡。
 * 四是標題「依據」底下的段落。
 * 空行與清單符號不算內容。
 * 其他任何內容，都當成決定變更。
 * S2-02 算「依據的最後變更」時，略過這種留言。
 */
export function isAnswerOnlyComment(c) {
  if (!isDecisionComment(c)) return false;
  let sawTitle = false;
  let inBasis = false;
  let answers = 0;
  let fixed = 0;
  for (const raw of String(c.body).split('\n')) {
    const line = raw.trim();
    if (EMPTY_LINE.test(line)) continue;
    if (BASIS_HEADING.test(line)) {
      inBasis = true;
      continue;
    }
    if (ANY_HEADING.test(line)) return false;
    if (inBasis) continue;
    if (!sawTitle) {
      sawTitle = true;
      continue;
    }
    if (parseAnswerLine(line)) answers += 1;
    else if (ANSWER_ONLY_LINE.test(line)) fixed += 1;
    else return false;
  }
  return answers === 1 && fixed === 1;
}

/** 從留言內文找出第一行合格的答案，找不到回傳 null。 */
export function findAnswer(body) {
  for (const line of String(body).split('\n')) {
    const a = parseAnswerLine(line);
    if (a) return a;
  }
  return null;
}

/**
 * 一張票的圖的答案。回傳 { decisions: 定案留言的數量, answer: 最後一筆合格答案的代號或 null }。
 * 同一張票有多則定案留言時，取最後一筆有合格答案的。
 */
export function answerOf(comments) {
  const decisions = (comments ?? []).filter(isDecisionComment);
  let answer = null;
  for (const c of decisions) answer = findAnswer(c.body)?.answer ?? answer;
  return { decisions: decisions.length, answer };
}

/** 解析設計圖冊 README 的目錄。回傳 [{ id, source: 來源檔欄（不含副檔名的路徑）, basis: [票號] }]。 */
export function parseAtlasDirectory(text) {
  const lines = String(text).split('\n');
  const start = lines.findIndex((l) => /^##\s*目錄\s*$/.test(l));
  if (start < 0) return [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const rows = [];
  let idCol = -1;
  let basisCol = -1;
  let sourceCol = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (/^##\s/.test(l)) break;
    if (!l.trim().startsWith('|')) {
      if (idCol >= 0) break;
      continue;
    }
    const c = cells(l);
    if (idCol < 0) {
      idCol = c.indexOf('編號');
      basisCol = c.indexOf('依據');
      sourceCol = c.indexOf('來源檔');
      if (idCol < 0 || basisCol < 0) return [];
      continue;
    }
    if (c.every((x) => /^:?-+:?$/.test(x))) continue;
    rows.push({ id: c[idCol], source: sourceCol >= 0 ? (c[sourceCol] ?? '').replace(/`/g, '').trim() : '', basis: [...(c[basisCol] ?? '').matchAll(/#(\d+)(?!\d)/g)].map((m) => Number(m[1])) });
  }
  return rows;
}

function tokenize(text) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
const CLOSE_VALUE_FLAGS = new Set(['-R', '--repo', '-c', '--comment', '-r', '--reason', '--duplicate-of']);

/** 從關票的陳述取出 { number, repo }。取不到票號時 number 是 null。 */
export function parseCloseTarget(text) {
  const api = String(text).match(/\brepos\/([^\s/"']+\/[^\s/"']+)\/issues\/(\d+)/);
  if (api) return { number: Number(api[2]), repo: api[1] };
  const tokens = tokenize(text);
  const at = tokens.findIndex((t, i) => t === 'close' && tokens[i - 1] === 'issue');
  let repo = null;
  let number = null;
  for (let i = at + 1; at >= 0 && i < tokens.length; i += 1) {
    const t = tokens[i];
    if (/^--?[A-Za-z-]+=/.test(t)) {
      const [k, ...v] = t.split('=');
      if (k === '--repo' || k === '-R') repo = v.join('=');
    } else if (CLOSE_VALUE_FLAGS.has(t)) {
      if (t === '-R' || t === '--repo') repo = tokens[i + 1] ?? null;
      i += 1;
    } else if (!t.startsWith('-') && number === null) {
      const n = t.match(/^#?(\d+)$/) ?? t.match(/\/issues\/(\d+)\b/);
      number = n ? Number(n[1]) : null;
    }
  }
  return { number, repo };
}

const COMMENT_VALUE_FLAGS = new Set(['-R', '--repo', '-b', '--body', '-F', '--body-file']);

/** 從留言的陳述取出票號。取不到時回傳 null。 */
export function parseCommentTarget(text) {
  const api = String(text).match(/\brepos\/[^\s/"']+\/[^\s/"']+\/issues\/(\d+)\/comments/);
  if (api) return Number(api[1]);
  const tokens = tokenize(text);
  const at = tokens.findIndex((t, i) => t === 'comment' && tokens[i - 1] === 'issue');
  for (let i = at + 1; at >= 0 && i < tokens.length; i += 1) {
    const t = tokens[i];
    if (/^--?[A-Za-z-]+=/.test(t)) continue;
    if (COMMENT_VALUE_FLAGS.has(t)) i += 1;
    else if (!t.startsWith('-')) {
      const n = t.match(/^#?(\d+)$/) ?? t.match(/\/issues\/(\d+)\b/);
      return n ? Number(n[1]) : null;
    }
  }
  return null;
}

/**
 * 同一個指令裡這個操作要送出的內文：指令本身（含 --body、--comment）、heredoc，以及 --body-file 指到的檔案。
 * 讀不到的檔案略過。結果用來找「【定案】」與答案行，不要求是完整的留言。
 */
export function pendingBodyText(op, readFile = (f) => fs.readFileSync(f, 'utf8')) {
  const parts = [String(op.text)];
  if (typeof op.heredoc === 'string') parts.push(op.heredoc);
  const m = String(op.text).match(/(?:^|\s)(?:--body-file|-F)(?:=|\s+)(\S+)/);
  if (m && m[1] !== '-') {
    const file = path.resolve(op.cwd ?? process.cwd(), m[1].replace(/^["']|["']$/g, ''));
    try {
      parts.push(op.written?.has(file) ? op.written.get(file) : readFile(file));
    } catch {
      // 讀不到就略過
    }
  }
  return parts.join('\n');
}

/** 把還沒上票的內文轉成假的留言，讓 answerOf 一起算。含【定案】時從標記起算。沒有標記但有答案行（關票的 --comment）也算定案。 */
export function pendingComment(text, { allowBare = false } = {}) {
  const at = text.match(new RegExp(`(?:^|\\n|["'=])\\s*${DECISION_MARKER}`));
  if (at) return { body: text.slice(text.indexOf(DECISION_MARKER, at.index)) };
  return allowBare && findAnswer(text) ?{ body: `${DECISION_MARKER}${text}` } : null;
}

/** 預設的查詢：gh issue view。查不到一律丟 GithubUnavailable。 */
export function ghFetchComments(number, { repo = REPO, cwd, env = process.env } = {}) {
  const comments = ghJson(['issue', 'view', String(number), '-R', repo || REPO, '--json', 'comments'], { cwd, env })?.comments;
  if (!Array.isArray(comments)) throw new GithubUnavailable('gh 輸出不是預期的 JSON');
  return comments;
}

export const COMMIT_ALL = /(?:^|\s)(?:--all|-[A-Za-z]*a[A-Za-z]*)(?=\s|$)/;

export function repoRoot(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (top.error || top.status !== 0) throw new Error('git rev-parse 失敗');
  return top.stdout.trim();
}

/**
 * 預設的目錄讀取。mode 是 'current' 時回傳工作目錄裡的目錄全文（關票用）。
 * mode 是 'commit' 時，這次提交沒有改圖冊目錄就回傳 null；有改時，沒有 -a 看暫存區的版本，有 -a 看工作目錄。
 */
export function gitReadAtlas({ cwd, command = '', mode = 'commit' }) {
  const root = repoRoot(cwd);
  const working = () => fs.readFileSync(path.join(root, ATLAS_README), 'utf8');
  if (mode === 'current') return working();
  const staged = git(cwd, ['diff', '--cached', '--name-only', '--', ATLAS_README]);
  if (staged.error || staged.status !== 0) throw new Error('git diff --cached 失敗');
  if (staged.stdout.trim()) {
    const shown = git(cwd, ['show', `:${ATLAS_README}`]);
    if (shown.error || shown.status !== 0) throw new Error('git show 失敗');
    return shown.stdout;
  }
  if (!COMMIT_ALL.test(command)) return null;
  const changed = git(cwd, ['diff', '--name-only', '--', ATLAS_README]);
  if (changed.error || changed.status !== 0) throw new Error('git diff 失敗');
  return changed.stdout.trim() ? working() : null;
}

/**
 * 目錄每一列的問題（S1-10 與 S1-02 發佈頁面共用）。對照表 atlasLegacy.ids 的列略過。
 * 回傳 [{ row, reason }]：row-without-basis（依據是空的）、no-atlas-answer（依據的票都沒有「畫，放圖冊」的答案）。
 */
export async function atlasRowProblems(text, map, commentsOf) {
  const legacy = new Set(map?.atlasLegacy?.ids ?? []);
  const bad = [];
  for (const row of parseAtlasDirectory(text)) {
    if (legacy.has(row.id)) continue;
    if (row.basis.length === 0) {
      bad.push({ row, reason: 'row-without-basis' });
      continue;
    }
    let ok = false;
    for (const n of row.basis) if (answerOf(await commentsOf(n)).answer === 'draw-atlas') ok = true;
    if (!ok) bad.push({ row, reason: 'no-atlas-answer' });
  }
  return bad;
}

const ANSWER_HELP = '答案只有三種：「不畫」、「畫，不放圖冊」、「畫，放圖冊」。';
const closeOps = (event) => (event?.tool_name === 'Bash' && typeof event.tool_input?.command === 'string' ? safeOps(event.tool_input.command, (t) => (['close', 'comment'].includes(detectCheckpoint(t)) ? detectCheckpoint(t) : null), event) : []);
export const commitOps = (event) => (event?.tool_name === 'Bash' && typeof event.tool_input?.command === 'string' ? safeOps(event.tool_input.command, (t) => (isGitCommit(t) ? 'commit' : null), event) : []);
function safeOps(command, classify, event) {
  try {
    return findOperations(command, classify, { cwd: event.cwd || process.cwd() });
  } catch {
    return [];
  }
}

const S109_HEAD = (n) => `關票被擋下（S1-09）：#${n}`;

/**
 * S1-09 的判斷。cs 是這張票的留言（含還沒上票的內文）。readText() 回傳目前的圖冊目錄全文，只在答案是「畫，放圖冊」時才讀。
 * head 是訊息的開頭，結束回合的檢查（S1-06）用自己的開頭。
 */
export function judgeS109(n, cs, readText, { head = S109_HEAD(n) } = {}) {
  const { answer } = answerOf(cs);
  if (answer !== 'draw-atlas') return { violation: false, reason: 'not-atlas-answer' };
  const text = readText();
  if (typeof text !== 'string') throw new Error('讀不到圖冊目錄');
  if (parseAtlasDirectory(text).some((row) => row.basis.includes(n))) return { violation: false, reason: 'in-atlas' };
  return {
    violation: true,
    reason: 'not-in-atlas',
    message: [
      `${head}的圖的答案是「畫，放圖冊」，但圖冊目錄沒有一列的「依據」含 #${n}。`,
      `補法：照 docs/design-atlas/README.md 的規則 6，在目錄加一列並把「依據」寫成 #${n}，改頁面並重新發佈。`,
      '使用者改答「畫，不放圖冊」或「不畫」時，在定案留言補一則以【定案】開頭的新留言，寫出新答案與原話。補完後重做原本的操作。',
    ].join('\n'),
  };
}

/**
 * S1-10 的判斷。text 是圖冊目錄全文，legacyIds 是不向票查的列。getComments(n) 回傳那張票的留言。
 * head 是訊息的開頭，結束回合的檢查（S1-06）用自己的開頭。
 */
export async function judgeS110(text, legacyIds, getComments, { head = '提交被擋下（S1-10）：' } = {}) {
  const bad = await atlasRowProblems(text, { atlasLegacy: { ids: legacyIds } }, getComments);
  if (bad.length === 0) return { violation: false, reason: 'all-rows-have-answer' };
  const list = bad.map(({ row }) => `${row.id}（依據：${row.basis.map((n) => `#${n}`).join('、') || '空'}）`).join('、');
  return {
    violation: true,
    reason: bad[0].reason,
    message: [
      `${head}圖冊目錄的這幾列對不到「畫，放圖冊」的答案：${list}。`,
      '補法：先問使用者這張圖要不要放圖冊。使用者答「畫，放圖冊」時，在依據的票補一則以【定案】開頭的留言，寫「圖的答案：畫，放圖冊。使用者原話：「…」」。',
      '使用者沒答放進圖冊時，從目錄拿掉那一列，把圖放到 docs/diagrams/decided/<票號>/。補完後重做原本的操作。',
    ].join('\n'),
  };
}

/**
 * 建三道檢查。fetchComments(number, { repo, cwd })：回傳留言陣列，查不到丟 GithubUnavailable。
 * readAtlas({ cwd, command, mode })：mode 是 'current' 時回傳目前的目錄全文；是 'commit' 時回傳這次提交的目錄全文，沒改目錄時回傳 null。
 * 同一組檢查內，同一張票只查一次。
 */
export function createAtlasChecks({ fetchComments = ghFetchComments, readAtlas = gitReadAtlas } = {}) {
  const memo = new Map();
  const comments = async (number, opts) => {
    const key = `${opts?.repo ?? ''}#${number}`;
    if (!memo.has(key)) memo.set(key, await fetchComments(number, opts));
    return memo.get(key);
  };

  // 同一個指令裡，排在關票之前、送到同一張票的留言，以及關票的 --comment，內文還沒上票，一併算入。
  const forEachClose = async (event, judge) => {
    let verdict = { violation: false, reason: 'not-applicable' };
    const ops = closeOps(event);
    for (const [index, op] of ops.entries()) {
      if (op.kind !== 'close') continue;
      const { number, repo } = parseCloseTarget(op.text);
      if (number === null) continue;
      const pending = [...ops.slice(0, index).filter((o) => o.kind === 'comment' && parseCommentTarget(o.text) === number), op]
        .map((o) => pendingComment(pendingBodyText(o), { allowBare: o.kind === 'close' }))
        .filter(Boolean);
      verdict = await judge(number, [...(await comments(number, { repo, cwd: op.cwd })), ...pending], op);
      if (verdict.violation) return verdict;
    }
    return verdict;
  };

  const s108 = {
    id: 'S1-08',
    evaluate: (event) => {
      return forEachClose(event, (n, cs) => {
        const { decisions, answer } = answerOf(cs);
        if (decisions === 0) return { violation: false, reason: 'no-decision-comment' };
        if (answer) return { violation: false, reason: 'answer-line-present' };
        return {
          violation: true,
          reason: 'no-answer-line',
          message: [
            `關票被擋下（S1-08）：#${n} 的定案留言沒有「圖的答案」那一行，或那一行沒有使用者原話。`,
            '補法：用 gh issue comment 補一則以【定案】開頭的留言，內含這一行：',
            '圖的答案：<答案>。使用者原話：「<使用者說的話>」',
            ANSWER_HELP,
            '原話必須是使用者在對話裡說的。補完後重新關票。',
          ].join('\n'),
        };
      });
    },
  };

  const s109 = {
    id: 'S1-09',
    evaluate: (event) => {
      return forEachClose(event, (n, cs, op) => judgeS109(n, cs, () => readAtlas({ cwd: op.cwd, mode: 'current' })));
    },
  };

  const s110 = {
    id: 'S1-10',
    evaluate: async (event, ctx) => {
      const ops = commitOps(event);
      if (ops.length === 0) return { violation: false, reason: 'not-commit' };
      const text = readAtlas({ cwd: ops[0].cwd, command: ops[0].text, mode: 'commit' });
      if (typeof text !== 'string') return { violation: false, reason: 'atlas-unchanged' };
      return judgeS110(text, ctx?.map?.atlasLegacy?.ids, (n) => comments(n, { cwd: ops[0].cwd }));
    },
  };

  return { s108, s109, s110 };
}
