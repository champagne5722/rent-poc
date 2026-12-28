// 開工前對表：新寫的內容和已定事項對照表相反時，指出哪一句、違反哪一條（工作單 C）。
// 做事的人不必填任何東西。只做固定規則的比對，不懂語意；擋不住的列在 docs/decisions/README.md。
//
//   node scripts/ci/decision-door.mjs          比對目前分支新增的內容（和 script-tests 同一份檢查）
//   node scripts/ci/decision-door-issue.mjs    票開立或編輯時比對（decision-door.yml 執行）
//   npm run decisions:bench                    用凍結的案例量誤報與漏報（decision-door-bench.mjs）
//
// 結束碼：0 沒有相反的內容，或這張 PR 只提醒；1 有相反的內容；2 沒有檢查到。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as registerModule from './decision-register.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SELF = 'scripts/ci/decision-door.mjs';
export const REGISTER = 'docs/decisions/register.json';
export const REPOSITORY = 'champagne5722/rent-poc';
export const LABEL = 'conflicts-decisions';
export const WAYS_OUT = [
  '把那一句改掉。',
  '那一句其實是在說還沒做或要拿掉：把話寫明白（例如「承租人登入頁要移除」），或在那一句或那一份手冊標「過渡做法」。',
  `線索太寬：在同一張 PR 改 ${REGISTER} 那一條的 triggers，量測（npm run decisions:bench）會擋住退步。`,
];

const list = (value) => (Array.isArray(value) ? value : []);

/** 作廢與待確認的不比對。工作單 E 併入後改用它的 isActive。 */
export function builtinIsActive(item) {
  if (item.status === '作廢') return false;
  if (item.kind !== '轉述' || list(item.quotes).length > 0) return true;
  // 轉述沒有引文：公開紀錄裡找得到定案的那一則留言才算數，否則當待確認。
  return list(item.sources).some((source) => /^#\d+ comment \d+$/.test(source));
}
const isActive = registerModule.isActive ?? builtinIsActive;
export const activeItems = (register) => list(register?.items).filter((item) => isActive(item));

/** 只看產品：程式、資料庫、決策紀錄、手冊、用詞表與設計系統。測試與示範資料常寫反例，不看。 */
const PRODUCT = /^(src\/|db\/|docs\/adr\/|docs\/manual\/|GLOSSARY\.md$|PRODUCT\.md$|DESIGN\.md$)/;
const TESTS = /\.(test|spec|e2e|walk|shot|fixture)\.[a-z]+$|(^|[-/])(suite|kit|fixtures?|test-[a-z-]+)\.ts$|\/(mock-data|fixtures)\//;
export const isProduct = (file) => PRODUCT.test(file) && !TESTS.test(file);
const isProse = (file) => file.endsWith('.md');
const COMMENT = /^\s*(\/\/|\/?\*|\{\/\*|--)/;

export const TRANSITION = '過渡做法';
const CLAUSE = '，,；：:|'; // 換了子句，說的就可能是另一件事
/** 否定字要緊接在線索的字前面才算。不動產、不同、不只這些「不」不是否定。 */
const NOT = '(?:不(?!動產|同|只|僅|論|過)|沒有?|無(?!論)|免|未|勿|禁止)';
/** 要拿掉的說法。前面有否定的（不刪、沒有拿掉）不算；後面接受詞的（移除舊元件）拿掉的是別的東西，也不算。 */
const DROP = '拿掉|移除|拆掉|拆除|刪掉|刪除|停用|退場|廢止|作廢|取代';
const REMOVE = `(?<!${NOT}[^${CLAUSE}]{0,3})(?:${DROP}|不做|不提供|不支援|不開放|還沒拆)`;
const NOT_BEFORE = new RegExp(`${NOT}(?:(?!${DROP})[^${CLAUSE}、（(「」]){0,6}$`);
const REMOVE_BEFORE = new RegExp(`(?:${REMOVE}|不採用|不再)：?(?:(?!之前|以前|前先|之後|以後|後(?!的)|時(?!間))[^${CLAUSE}]){0,60}$`);
const REMOVE_AFTER = new RegExp(`^[^${CLAUSE}]{0,40}?${REMOVE}(?=$|[，,、（(；：:|\\s」]|了|後|時|前|的|之|並)`);
/** 整句是在標明過渡、還沒做、被伺服器拒絕（回 403），或在引用不該用的說法。 */
const MARKED = /過渡|退場|已定.{0,30}還沒做|(?:目前|現在).{0,15}仍|次數(?:是|為)? ?0|」，?改[成為]|回 40[134]|反例|舊的?說法|^\s*_avoid_|^\s*adr-\d{4} 決議 \d+ 讓/;

const compiled = new Map();
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * 線索的一個字在這一句的每一次出現，是不是在說那件事本身（true），還是在說沒有或要拿掉（false）。
 * 「承租人…登入」的「…」代表同一個子句裡依序出現，中間最多 20 個字。
 */
function uses(sentence, word) {
  const parts = word.toLowerCase().split('…');
  if (!parts.every((part) => sentence.includes(part))) return []; // 絕大多數的句子在這裡就結束
  if (!compiled.has(word)) compiled.set(word, new RegExp(parts.map((part) => `(${escape(part)})`).join(`[^${CLAUSE}、]{0,20}?`), 'dg'));
  const pattern = compiled.get(word);
  return [...sentence.matchAll(pattern)].map((match) => {
    const denied = match.indices.slice(1).some(([start]) => NOT_BEFORE.test(sentence.slice(0, start)));
    return !(denied || REMOVE_BEFORE.test(sentence.slice(0, match.index)) || REMOVE_AFTER.test(sentence.slice(match.index + match[0].length)));
  });
}

/** 一組線索：字的清單，或 { all: 字的清單, in: 只在這些路徑底下算 }。 */
const groupOf = (group) => (Array.isArray(group) ? { all: group } : group);
const under = (file, prefixes) => list(prefixes).some((prefix) => file?.startsWith(prefix));

/**
 * 比對。lines 是 { at, text, file?, transitional?, declined? }；files 是 { file, isNew }；issue 是交接議題或票自己的編號。
 * 回傳 conflicts（相反）與 touched（編號 → 理由，碰到但不算相反）。
 */
export function compare({ register, lines = [], files = [], issue }) {
  const conflicts = [];
  const touched = new Map();
  const sentences = lines.flatMap((line) =>
    line.text.replaceAll('**', '').toLowerCase().split(/[。；！？\n]/).map((part, index) => ({ ...line, part, shown: line.text.split(/[。；！？\n]/)[index].trim() })),
  );
  for (const item of activeItems(register)) {
    const { retired, paths, words } = item.triggers ?? {};
    const touch = (why) => touched.has(item.id) || touched.set(item.id, why);
    const seen = new Set();
    for (const { file, isNew } of files) {
      if (under(file, retired) && isNew) conflicts.push({ item, at: file, sentence: `在已定要退場的路徑新增檔案 ${file}` });
      else if (under(file, retired) || under(file, paths)) touch(`改到 ${file}`);
    }
    for (const { at, part, shown, file, transitional, declined } of sentences) {
      for (const group of list(words).map(groupOf)) {
        if (group.in && !under(file, group.in)) continue;
        const found = group.all.map((word) => uses(part, word));
        if (found.some((each) => each.length === 0)) continue;
        if (transitional || declined || MARKED.test(part) || !found.every((each) => each.includes(true))) touch(`${at}：${shown}`);
        else if (!seen.has(`${at}\n${shown}`)) {
          seen.add(`${at}\n${shown}`);
          conflicts.push({ item, at, sentence: shown });
        }
      }
      for (const prefix of [...list(retired), ...list(paths)]) if (!file && part.includes(prefix.toLowerCase())) touch(`${at}：${shown}`);
    }
    if (issue && list(item.gaps).some((gap) => gap.ticket === issue)) touch(`#${issue} 是它的缺口要做的票`);
  }
  for (const { item } of conflicts) touched.delete(item.id);
  return { conflicts, touched };
}

/** 新增的行 → 要比對的句子與檔案。added 是 { file, isNew, transitional, lines: [{ no, text }] }。 */
export function compareAdded({ register, added, issue }) {
  const product = added.filter(({ file }) => isProduct(file));
  // 已退場的路徑裡既有的檔（例如安全修補）只提醒，所以它們的句子不比對。
  const retired = activeItems(register).flatMap((item) => list(item.triggers?.retired));
  const lines = product.filter(({ file, isNew }) => isNew || !under(file, retired)).flatMap(({ file, transitional, lines: rows }) =>
    rows.filter(({ text }) => text.trim() && (isProse(file) || !COMMENT.test(text))).map(({ no, text }) => ({ at: `${file}:${no}`, file, transitional, text })),
  );
  return compare({ register, lines, files: product, issue });
}

const DECLINED_HEADING = /^#+\s*(?:不做|不在範圍|out of scope)/i;
const KEPT = /已有|不改|沿用|維持|照舊/; // 「不做」底下的「承租人端畫面：已有，不改」說的是留著它

/** 票的標題與本文。HTML 註解不看。「不做」段落的條列是在說不做，除非那一條寫的是留著。 */
export function compareIssue({ register, title, body, number }) {
  const rows = String(body ?? '').replace(/<!--[\s\S]*?-->/g, (hidden) => hidden.replace(/[^\n]/g, '')).split(/\r?\n/);
  let declined = false;
  const lines = [{ at: '標題', text: String(title ?? '') }];
  for (const [index, text] of rows.entries()) {
    if (/^#+\s/.test(text)) declined = DECLINED_HEADING.test(text);
    lines.push({ at: `本文第 ${index + 1} 行`, text, declined: declined && /^\s*([-*]|\d+\.)\s/.test(text) && !KEPT.test(text) });
  }
  return compare({ register, lines, issue: number });
}

/** 給人看的樣子：同一句合成一筆，附違反的每一條與那一條的原話、日期。 */
export function explain(conflicts) {
  const rows = new Map();
  for (const { item, at, sentence } of conflicts) {
    const key = `${at}\n${sentence}`;
    if (!rows.has(key)) rows.set(key, { place: at, sentence, against: [] });
    const [quote] = list(item.quotes);
    const said = quote ? `原話（${quote.date}）：「${quote.text}」` : `沒有逐字原話，${item.kind}（${item.date}），出處 ${list(item.sources).join('、')}`;
    rows.get(key).against.push(`違反 ${item.id}「${item.content}」。${said}`);
  }
  return [...rows.values()];
}

/** git diff -U0 的輸出 → 每個檔新增的行與行號。 */
export function addedLines(diff) {
  const files = [];
  let current = null;
  let no = 0;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      current = { file: null, isNew: false, transitional: false, lines: [] };
      files.push(current);
    } else if (line.startsWith('@@')) {
      inHunk = true;
      no = Number(/\+(\d+)/.exec(line)[1]);
    } else if (!inHunk && line.startsWith('new file mode')) current.isNew = true;
    else if (!inHunk && line.startsWith('+++ ')) current.file = line.slice(4).replace(/^b\//, '').replace(/\t$/, '');
    else if (inHunk && line.startsWith('+')) current.lines.push({ no: no++, text: line.slice(1) });
  }
  return files.filter(({ file }) => file && file !== '/dev/null');
}

export const DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--no-color', '--no-ext-diff', '-U0'];
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 29 });
const tryGit = (...args) => {
  try {
    return git(...args);
  } catch {
    return null;
  }
};
const readJson = (path) => (path && fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, 'utf8')) : null);

/**
 * 這張 PR 是不是在這道檢查併入 dev 之前就開了。是的話只提醒、不擋。
 * CI 用 GitHub 給的開 PR 時間；本機沒有這個時間，用分支上最早的 commit 代替。
 */
function openedBeforeGate(env) {
  const dev = env.DECISION_BASE || 'origin/dev';
  const started = tryGit('log', '--first-parent', '-m', '--diff-filter=A', '--format=%cI', dev, '--', SELF)?.trim().split('\n').at(-1);
  if (!started) return false; // dev 上還沒有這道檢查：就是帶它進來的這張 PR
  const opened = readJson(env.GITHUB_EVENT_PATH)?.pull_request?.created_at;
  const times = opened ? [opened] : git('log', '--no-merges', '--format=%cI', `${dev}..HEAD`).split('\n').filter(Boolean);
  return times.some((time) => Date.parse(time) < Date.parse(started));
}

export const issueNumber = (value) => Number(/^(?:#|https:\/\/github\.com\/champagne5722\/rent-poc\/issues\/)?(\d+)$/.exec(String(value ?? '').trim())?.[1]) || null;

/** 交接議題帶著標籤時不得開工。回傳問題文字，沒有問題時是 null。 */
export async function handoffProblem(issue, api) {
  const { labels = [] } = await api(`issues/${issue}`);
  if (!labels.some((label) => (label.name ?? label) === LABEL)) return null;
  const mine = await findComment(issue, api);
  return `交接議題 #${issue} 帶著標籤 ${LABEL}：票上有句子和已定事項相反，改好之前不得開工。看這一則留言：${mine?.html_url ?? `https://github.com/${REPOSITORY}/issues/${issue}`}`;
}

export const MARKER = '<!-- decision-door -->';
/** 票上固定的那一則留言。只認 Actions 帳號自己的，別人照抄標記不算。 */
export async function findComment(issue, api) {
  for (let page = 1; ; page += 1) {
    const comments = await api(`issues/${issue}/comments?per_page=100&page=${page}`);
    const mine = comments.find((comment) => comment.user?.login === 'github-actions[bot]' && comment.body?.startsWith(MARKER));
    if (mine || comments.length < 100) return mine;
  }
}

/** 比對目前分支。回傳 { problems, reminders }；沒有檢查到時是 { error }。 */
export async function inspect(env = process.env, api = (path) => registerModule.githubJson(path, undefined, 'GET', env.DECISION_DOOR_TOKEN)) {
  const base = registerModule.readBase();
  if (base.error) return { error: base.error };
  const added = addedLines(git(...DIFF, base.commit)).map((entry) => ({
    ...entry,
    transitional: isProse(entry.file) && fs.readFileSync(`${ROOT}${entry.file}`, 'utf8').includes(TRANSITION),
  }));
  if (added.length === 0) return { problems: [], reminders: [] };
  const issue = issueNumber(readJson(`${ROOT}changes/current/change-meta.json`)?.handoff_issue);
  const register = registerModule.parseRegister(fs.readFileSync(`${ROOT}${REGISTER}`, 'utf8')).data;
  const { conflicts, touched } = compareAdded({ register, added, issue });
  const problems = explain(conflicts).map(({ place, sentence, against }) => [place, `  這一句：${sentence}`, ...against.map((line) => `  ${line}`)].join('\n'));
  const reminders = [...touched].map(([id, why]) => `碰到 ${id}「${register.items.find((item) => item.id === id).content}」：${why}`);
  const unchecked = [];
  // 只有 CI 有這個 token；本機沒有時不查標籤，照實說。
  if (issue && env.DECISION_DOOR_TOKEN) {
    const problem = await handoffProblem(issue, api);
    if (problem) problems.push(problem);
  } else if (issue) unchecked.push(`沒有查交接議題 #${issue} 的標籤（只在 CI 查）`);
  return { problems, reminders, unchecked, remindOnly: problems.length > 0 && openedBeforeGate(env) };
}

export function report({ problems, reminders, unchecked = [], remindOnly }) {
  const out = [];
  if (remindOnly) out.push('這張 PR 在這道檢查併入之前就開了，下面只提醒，不擋。');
  if (problems.length > 0) out.push(`有 ${problems.length} 處和已定事項相反：`, ...problems, '三條出路，選一條：', ...WAYS_OUT.map((way, index) => `${index + 1}. ${way}`));
  else out.push('沒有找到和已定事項相反的句子。這不代表一定沒有，擋不住的列在 docs/decisions/README.md。');
  return [...out, ...reminders, ...unchecked].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await inspect();
  console.log(result.error ?? report(result));
  process.exitCode = result.error ? 2 : result.problems.length > 0 && !result.remindOnly ? 1 : 0;
}
