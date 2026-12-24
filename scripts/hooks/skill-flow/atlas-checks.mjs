// S1-08、S1-09、S1-10：圖的答案與設計圖冊（#666，規格 #658「第一段：圖與設計圖冊」）。
// S1-08：定案留言必須有一行記下圖的答案，附使用者原話，或主控定案的理由與「影響商業走向：否」（#1014）。關票之前查。
// S1-09：答「畫，放圖冊」的票，圖冊目錄必須有一列的「依據」含這張票。關票之前查。
// S1-10：圖冊目錄每一列，「依據」的票必須有一筆「畫，放圖冊」的答案。改目錄的提交之前查。
// 不依賴 Claude Code。每道檢查是 { id, evaluate }，交給 runCheck。GitHub 查詢與目錄讀取可注入，測試不連線。
import fs from 'node:fs';
import path from 'node:path';
import { createCommentStore } from './comment-store.mjs';
import { GithubUnavailable, REPO, ghJson, git, githubBatchTimeoutMs, runGh } from './gh-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { FINAL_MARKER as DECISION_MARKER, operationBody, startsWithMarker } from './comment-lib.mjs';
import { isGitCommit } from './protected-files.mjs';

export { REPO, git };
export const ATLAS_README = 'docs/design-atlas/README.md';
export { DECISION_MARKER };

/** 圖的答案有三種。key 是程式用的代號，label 是寫在留言裡的字。 */
export const ANSWERS = [
  { key: 'draw-no-atlas', label: '畫，不放圖冊' },
  { key: 'draw-atlas', label: '畫，放圖冊' },
  { key: 'none', label: '不畫' },
];
const ANSWER_LINE = /^[\s>*\-+]*(?:\*\*)?圖的答案(?:\*\*)?\s*[:：]\s*(?:\*\*)?(.*)$/;
const QUOTE = /[「『“"]([^」』”"]+)[」』”"]/;

/** 主控定案只接受這兩種答案。「畫，放圖冊」一律要使用者原話（#624、#658：圖冊只放使用者說要放的圖）。 */
const MASTER_ANSWERS = ['none', 'draw-no-atlas'];
const IMPACT = /影響商業走向\s*[:：]\s*(?:\*\*)?\s*(是|否)(?![是否])/;

/**
 * 分析一行。不是答案行回傳 null。
 * 合格回傳 { answer, source: 'user' | 'master', quote }。quote 是使用者原話或主控的理由。
 * 不合格回傳 { problem }，problem 是原因：no-quote、master-no-reason、master-impact-missing、master-impact-yes、master-atlas、unknown-answer。
 */
function analyzeAnswerLine(line) {
  const m = String(line).match(ANSWER_LINE);
  if (!m) return null;
  const rest = m[1].replace(/,/g, '，').trimStart();
  const found = ANSWERS.find((a) => rest.startsWith(a.label));
  if (!found) return { problem: 'unknown-answer' };
  const tail = rest.slice(found.label.length);
  // 只有「主控定案：」（含冒號）才走主控定案路徑。「照主控定案」這類字樣照舊當使用者原話。
  const masterAt = tail.search(/主控定案\s*[:：]/);
  // 找「原話：」與「影響商業走向」之前，先去掉主控定案的理由（引號內的字不算欄位）。
  const outside = masterAt < 0 ? tail : tail.replace(/主控定案\s*[:：]\s*[「『“"][^」』”"]*[」』”"]/, '');
  const userAt = outside.search(/原話\s*[:：]/);
  if (masterAt < 0 || userAt >= 0) {
    const quote = outside.slice(Math.max(userAt, 0)).match(QUOTE)?.[1]?.trim();
    return quote ? { answer: found.key, source: 'user', quote } : { problem: 'no-quote' };
  }
  const reason = tail.match(/主控定案\s*[:：]\s*[「『“"]([^」』”"]*)[」』”"]/)?.[1]?.trim();
  if (!reason) return { problem: 'master-no-reason' };
  const impact = outside.match(IMPACT)?.[1];
  if (!impact) return { problem: 'master-impact-missing' };
  if (impact === '是') return { problem: 'master-impact-yes' };
  if (!MASTER_ANSWERS.includes(found.key)) return { problem: 'master-atlas' };
  return { answer: found.key, source: 'master', quote: reason };
}

/**
 * 解析一行。回傳 { answer, source, quote }，不合格式時回傳 null。
 * 兩種合格寫法（規格 #1012，規則的正本在 docs/agents/workflow.md「畫圖的流程」）：
 * 使用者回答：`圖的答案：<三種答案之一>。使用者原話：「<原話>」`。原話必須有內容。
 * 主控定案：`圖的答案：<不畫或畫，不放圖冊>。主控定案：「<理由>」。影響商業走向：否`。理由必須有內容。
 */
export function parseAnswerLine(line) {
  const a = analyzeAnswerLine(line);
  return a && !a.problem ? a : null;
}

/** 各種不合格原因的白話，S1-08 的訊息用。 */
const PROBLEM_TEXT = {
  'master-no-reason': '主控定案的答案行沒有理由。「主控定案：「…」」的引號裡必須有內容。',
  'master-impact-missing': '主控定案的答案行沒有寫「影響商業走向：否」。',
  'master-impact-yes': '答案行寫了「影響商業走向：是」，但只有主控定案。影響商業走向的圖必須用使用者原話的寫法。',
  'master-atlas': '主控定案只接受「不畫」與「畫，不放圖冊」。「畫，放圖冊」必須用使用者原話的寫法，因為圖冊只放使用者說要放的圖。',
  'no-quote': '答案行沒有使用者原話，或原話是空的。',
};

/** 這批留言的定案留言裡，不合格的答案行的原因（去重）。 */
export function answerProblems(comments) {
  const out = new Set();
  for (const c of (comments ?? []).filter(isDecisionComment)) {
    for (const line of String(c.body).split('\n')) {
      const a = analyzeAnswerLine(line);
      if (a?.problem && PROBLEM_TEXT[a.problem]) out.add(a.problem);
    }
  }
  return [...out];
}

/** 留言是不是定案留言。 */
export const isDecisionComment = (c) => startsWithMarker(c?.body, DECISION_MARKER);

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
    // 第一行是定案的標題行，得帶標題符號（#1270）
    if (!sawTitle) {
      sawTitle = true;
      continue;
    }
    if (BASIS_HEADING.test(line)) {
      inBasis = true;
      continue;
    }
    if (ANY_HEADING.test(line)) return false;
    if (inBasis) continue;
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

/** 這個操作要送出的內文：留言、建 issue 的本文，或關票的 --comment。讀不到或沒有內文時是空字串。讀法與檢查點閘門相同（comment-lib.mjs）。 */
export const pendingBodyText = (op, readFile) => operationBody(op, { readFile }) ?? '';

/** 把還沒上票的內文轉成假的留言，讓 answerOf 一起算。不是定案留言但有答案行（關票的 --comment）也算定案。 */
export function pendingComment(text, { allowBare = false } = {}) {
  if (startsWithMarker(text, DECISION_MARKER)) return { body: text };
  return allowBare && findAnswer(text) ? { body: `${DECISION_MARKER}${text}` } : null;
}

/** 預設的查詢：gh issue view。查不到一律丟 GithubUnavailable。 */
export function ghFetchComments(number, { repo = REPO, cwd, env = process.env } = {}) {
  const comments = ghJson(['issue', 'view', String(number), '-R', repo || REPO, '--json', 'comments'], { cwd, env })?.comments;
  if (!Array.isArray(comments)) throw new GithubUnavailable('gh 輸出不是預期的 JSON');
  return comments;
}

const MANY_BATCH = 40;
const COMMENT_FIELDS = 'pageInfo { hasNextPage endCursor } nodes { id body createdAt url author { login } }';

/**
 * 一次查多張票的全部留言（GraphQL，一個查詢最多 40 張票）。回傳 Map(票號 → 留言陣列)。
 * 留言超過 100 則的票，用游標續頁取到沒有下一頁，較新的留言不會漏。
 * 一張票查不到（null）或續頁途中失敗時，那一張不放進 Map，由 comment-store 的單張查詢接手（不回傳不完整的留言）；
 * gh 對部分失敗的 GraphQL 會回結束碼 1 而 stdout 仍有 data，這個情形照樣取用 data。整個查詢失敗才丟 GithubUnavailable。
 * 逾時：有時間總額時 min(剩餘, max(4000, 剩餘 - 4000))，替後面的檢查留時間；沒有時用 30 秒。續頁用同一個算法。run 可注入（測試用），預設是 runGh。
 */
export async function ghFetchCommentsMany(numbers, { repo = REPO, cwd, env = process.env, run = runGh } = {}) {
  const [owner, name] = String(repo || REPO).split('/');
  const query = (fields) => `query { repository(owner: "${owner}", name: "${name}") { ${fields} } }`;
  const exec = (q) => {
    const r = run(['api', 'graphql', '-f', `query=${q}`], { cwd, env, timeoutMs: githubBatchTimeoutMs() });
    if (r.error || typeof r.stdout !== 'string' || r.stdout === '') throw new GithubUnavailable(`gh api graphql 失敗：${r.error?.code ?? r.status}`);
    let json;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      throw new GithubUnavailable('gh 輸出不是 JSON');
    }
    const repository = json?.data?.repository;
    if (!repository || typeof repository !== 'object') throw new GithubUnavailable(`gh api graphql 失敗：${r.status}`);
    return repository;
  };
  const pageField = (n, after) => `i${n}: issue(number: ${n}) { comments(first: 100${after ? `, after: "${after}"` : ''}) { ${COMMENT_FIELDS} } }`;
  const out = new Map();
  const unique = [...new Set(numbers.map(Number))];
  for (let i = 0; i < unique.length; i += MANY_BATCH) {
    const chunk = unique.slice(i, i + MANY_BATCH);
    const repository = exec(query(chunk.map((n) => pageField(n)).join(' ')));
    for (const n of chunk) {
      let page = repository[`i${n}`]?.comments;
      if (!page || !Array.isArray(page.nodes)) continue;
      const all = [...page.nodes];
      let complete = true;
      while (page.pageInfo?.hasNextPage && page.pageInfo.endCursor) {
        try {
          page = exec(query(pageField(n, page.pageInfo.endCursor)))[`i${n}`]?.comments;
        } catch {
          page = null;
        }
        if (!page || !Array.isArray(page.nodes)) {
          complete = false;
          break;
        }
        all.push(...page.nodes);
      }
      if (complete) out.set(n, all);
    }
  }
  return out;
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
export async function atlasRowProblems(text, map, commentsOf, { onlyIds = null } = {}) {
  const legacy = new Set(map?.atlasLegacy?.ids ?? []);
  const bad = [];
  for (const row of parseAtlasDirectory(text)) {
    if (legacy.has(row.id)) continue;
    if (onlyIds && !onlyIds.has(row.id)) continue;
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

const WORKFLOW_RULE = 'docs/agents/workflow.md 的「畫圖的流程」';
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
export async function judgeS110(text, legacyIds, getComments, { head = '提交被擋下（S1-10）：', onlyIds = null } = {}) {
  const bad = await atlasRowProblems(text, { atlasLegacy: { ids: legacyIds } }, getComments, { onlyIds });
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
 * fetchManyComments(numbers, { cwd })：一次回傳多張票的留言 Map，提交圖冊目錄時用。預設用 GraphQL；注入 fetchComments 而沒有注入它時不批次。
 * 同一組檢查內，同一張票只查一次。
 */
export function createAtlasChecks({ fetchComments = ghFetchComments, fetchManyComments = fetchComments === ghFetchComments ? ghFetchCommentsMany : undefined, readAtlas = gitReadAtlas, store = createCommentStore({ fetchComments, fetchMany: fetchManyComments }) } = {}) {
  const comments = (number, opts) => store.get(number, opts);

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
            `關票被擋下（S1-08）：#${n} 的定案留言沒有合格的「圖的答案」那一行。`,
            ...answerProblems(cs).map((p) => `原因：${PROBLEM_TEXT[p]}`),
            '補法：用 gh issue comment 補一則以【定案】開頭的留言，內含下列兩種寫法之一：',
            '寫法一，使用者回答（影響商業走向的圖必須用這一種）：圖的答案：<答案>。使用者原話：「<使用者說的話>」',
            '寫法二，主控定案：圖的答案：<答案>。主控定案：「<理由>」。影響商業走向：否',
            ANSWER_HELP,
            '寫法二的答案只能是「不畫」或「畫，不放圖冊」，理由必須有內容。原話必須是使用者在對話裡說的。',
            `什麼算影響商業走向，以及何時要問使用者：${WORKFLOW_RULE}。補完後重新關票。`,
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
      // 提交圖冊目錄仍查全部的列（#1346）：先用一次批次查詢取回全部依據的票，之後每張票只查一次
      const legacy = new Set(ctx?.map?.atlasLegacy?.ids ?? []);
      await store.prefetch(parseAtlasDirectory(text).filter((row) => !legacy.has(row.id)).flatMap((row) => row.basis), { cwd: ops[0].cwd });
      return judgeS110(text, ctx?.map?.atlasLegacy?.ids, (n) => comments(n, { cwd: ops[0].cwd }));
    },
  };

  return { s108, s109, s110 };
}
