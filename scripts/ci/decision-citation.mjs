// 每張 PR 要寫出碰到已定事項對照表的哪幾條、怎麼守住（#1766）。
// 寫在交件檔的 decision_check：大改動在 gate2-spec-knowledge.json，小改動在 short-card.json。
//
//   node scripts/ci/decision-citation.mjs                  檢查目前分支的宣告（和 script-tests 同一份檢查）
//   node scripts/ci/decision-citation.mjs --read 角色 S20  讀某個分類或某幾條的完整內容
//   node scripts/ci/decision-citation.mjs --draft S20      印出要填的 decision_check，程式看得出來的條目會自動帶入
//
// 結束碼：0 通過；1 沒過；2 沒有檢查到（找不到和 dev 的共同祖先）。
// 程式不懂語意。擋得住與擋不住的列在 docs/decisions/README.md「每張 PR 的引用」。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseRegister, readBase } from './decision-register.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SELF = 'scripts/ci/decision-citation.mjs';
const REGISTER = 'docs/decisions/register.json';
const CURRENT = 'changes/current';
const MIN_TEXT = 8; // 「不相關」「有守住」這種看不出理由的不收
/** 編號比這個小的 PR 在關卡之前就開了，見 startedBefore。 */
export const FIRST_PR = 1767;
/** 這些地方會照抄或談論已定事項，出現關鍵字不代表改動碰到它。 */
const NOT_SCANNED = ['changes/', 'docs/decisions/'];

const list = (value) => (Array.isArray(value) ? value : []);
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const live = (item) => item.status !== '作廢';
const itemsOf = (register) => list(register?.items);

/** 決定本身的版本。缺口、證據與出處常常更新，不影響決定，不算在內。 */
export function versionOf(item) {
  const quotes = list(item.quotes).map((q) => [q.text, q.date, q.level, q.source, q.context]);
  const parts = [item.content, item.kind, item.date, item.status, item.note, quotes, [...list(item.related)].sort()];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
}

const issueNumber = (value) => Number(/(\d+)\/?$/.exec(String(value ?? ''))?.[1]) || null;

/**
 * 不必懂語意就看得出這張 PR 碰到的條目，回傳 編號 → 理由。
 * 線索同時看 dev 上的表，所以在同一張 PR 把線索或缺口拿掉，照樣要引用。
 */
export function requiredItems({ register, baseRegister, issue, files = [], added = [], describes = [] }) {
  const found = new Map();
  const current = new Map(itemsOf(register).map((item) => [item.id, item]));
  const mark = (id, why) => {
    if (current.has(id) && live(current.get(id)) && !found.has(id)) found.set(id, why);
  };
  const lines = [
    ...added.filter(({ file }) => !NOT_SCANNED.some((at) => file.startsWith(at))).map(({ file, line }) => ({ at: `${file} 新增的內容`, line })),
    ...describes.map((line) => ({ at: '交件檔的標題或說明', line })),
  ].map(({ at, line }) => ({ at, line: line.toLowerCase() }));

  for (const item of [...itemsOf(register), ...itemsOf(baseRegister)]) {
    if (issue && list(item.gaps).some((gap) => gap.ticket === issue)) mark(item.id, `交接議題 #${issue} 是它的缺口要做的票`);
    const file = files.find((name) => list(item.triggers?.paths).some((prefix) => name.startsWith(prefix)));
    if (file) mark(item.id, `改到 ${file}`);
    for (const words of list(item.triggers?.words)) {
      const hit = lines.find(({ line }) => words.every((word) => line.includes(word.toLowerCase())));
      if (hit) mark(item.id, `${hit.at}同一行有「${words.join('」「')}」`);
    }
  }
  if (baseRegister) {
    const before = new Map(itemsOf(baseRegister).map((item) => [item.id, JSON.stringify(item)]));
    for (const item of current.values()) if (before.get(item.id) !== JSON.stringify(item)) mark(item.id, '這張 PR 改了表上的這一條');
  }
  return found;
}

/** 檢查宣告，回傳問題清單。 */
export function checkCitations({ check, register, required = new Map(), changeId, baseChangeId }) {
  const problems = [];
  if (text(changeId) && changeId === baseChangeId) problems.push(`交件檔還是上一張 PR 的（change_id ${changeId}），要換成這張 PR 的`);
  if (!check || !Array.isArray(check.touched) || !Array.isArray(check.not_touched)) {
    return [...problems, '交件檔沒有 decision_check，或缺 touched、not_touched 清單'];
  }
  const byId = new Map(itemsOf(register).map((item) => [item.id, item]));
  const reasons = new Set();
  const reason = (label, field, value) => {
    const said = text(value);
    if (said.length < MIN_TEXT) problems.push(`${label}：${field} 沒寫，或短到看不出理由`);
    else if (reasons.has(said)) problems.push(`${label}：${field} 和另一處一字不差，要各自寫`);
    reasons.add(said);
  };

  const cited = new Set();
  const groups = new Set();
  for (const entry of check.touched) {
    const id = text(entry?.id) || '（沒寫編號）';
    const item = byId.get(id);
    if (cited.has(id)) problems.push(`${id}：重複引用`);
    cited.add(id);
    if (!item) {
      problems.push(`${id}：表上沒有這一條`);
      continue;
    }
    if (!live(item)) {
      problems.push(`${id}：已作廢，不能再當依據。原因：${item.note}`);
      continue;
    }
    groups.add(item.group);
    if (entry.content !== item.content || entry.version !== versionOf(item)) {
      problems.push(`${id}：引用的不是表上現在的版本。現在是「${item.content}」（${versionOf(item)}），重讀這一條再改`);
    }
    if (text(entry.how) === item.content) problems.push(`${id}：how 只是照抄條目，要寫這張 PR 怎麼守住`);
    else reason(id, 'how', entry.how);
  }
  for (const [id, why] of required) if (!cited.has(id)) problems.push(`${id}「${byId.get(id).content}」：沒有引用，但${why}`);

  const known = new Set(itemsOf(register).filter(live).map((item) => item.group));
  const reviewed = new Set();
  for (const entry of check.not_touched) {
    const group = text(entry?.group) || '（沒寫分類）';
    if (!known.has(group)) problems.push(`分類「${group}」不在表上（有：${[...known].join('、')}）`);
    else if (groups.has(group)) problems.push(`分類「${group}」已經引用了條目，不能又寫沒碰到`);
    else if (reviewed.has(group)) problems.push(`分類「${group}」重複`);
    reviewed.add(group);
    reason(`分類「${group}」`, 'why', entry?.why);
  }
  for (const group of known) {
    if (!groups.has(group) && !reviewed.has(group)) problems.push(`分類「${group}」沒有交代：引用碰到的條目，或在 not_touched 寫查過之後為什麼沒碰到`);
  }
  return problems;
}

/** git diff -U0 的輸出 → 每一行新增的內容與它的檔案。 */
export function addedLines(diff) {
  const added = [];
  let file = null;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) inHunk = false;
    else if (line.startsWith('@@')) inHunk = true;
    else if (!inHunk && line.startsWith('+++ ')) file = line.slice(4).replace(/^b\//, '').replace(/\t$/, '');
    else if (inHunk && line.startsWith('+')) added.push({ file, line: line.slice(1) });
  }
  return added;
}

const git = (...args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 29 });
const tryGit = (...args) => {
  try {
    return git(...args);
  } catch {
    return null;
  }
};
const readJson = (rel) => (fs.existsSync(`${ROOT}${rel}`) ? JSON.parse(fs.readFileSync(`${ROOT}${rel}`, 'utf8')) : null);

/**
 * 關卡併入之前就開著的 PR，分支上還沒有這支程式時只提醒、不擋。
 * CI 簽出的是和 dev 合併後的版本，第二個父節點才是 PR 自己的分支。分支併入新的 dev 之後就照常檢查。
 */
function startedBefore(env) {
  const pr = Number(/^refs\/pull\/(\d+)\/merge$/.exec(env.GITHUB_REF ?? '')?.[1]);
  return pr > 0 && pr < FIRST_PR && tryGit('rev-parse', '--verify', 'HEAD^2') !== null && tryGit('cat-file', '-e', `HEAD^2:${SELF}`) === null;
}

/** 讀目前分支的宣告並檢查。回傳 { problems }，或 { skipped }、{ error }。 */
export function inspect(env = process.env) {
  const base = readBase();
  if (base.error) return { error: base.error };
  const files = git('diff', '--no-renames', '--name-only', '-z', base.commit).split('\0').filter(Boolean);
  if (files.length === 0) return { skipped: '和 dev 沒有差異，沒有要宣告的改動' };
  if (startedBefore(env)) return { skipped: '這張 PR 在關卡之前就開了，這次只提醒。併入最新的 dev 時要補 decision_check' };

  const { data: register, problems: broken } = parseRegister(fs.readFileSync(`${ROOT}${REGISTER}`, 'utf8'));
  if (!register) return { problems: broken };
  const meta = readJson(`${CURRENT}/change-meta.json`) ?? {};
  const baseMeta = JSON.parse(tryGit('show', `${base.commit}:${CURRENT}/change-meta.json`) ?? '{}');
  const gate1 = readJson(`${CURRENT}/gate1-goal-unknowns.json`);
  const major = meta.mode === 'major';
  const card = readJson(`${CURRENT}/${major ? 'gate2-spec-knowledge.json' : 'short-card.json'}`);
  const describes = [meta.title, ...(major ? [gate1?.business_problem, gate1?.p2_direction?.restated_problem, card?.spec_summary] : [card?.change_summary])];
  const required = requiredItems({
    register,
    baseRegister: base.raw ? parseRegister(base.raw).data : null,
    issue: issueNumber(meta.handoff_issue),
    files,
    added: addedLines(git('diff', '--no-renames', '--no-color', '--no-ext-diff', '-U0', base.commit)),
    describes: describes.map(text).filter(Boolean),
  });
  const problems = checkCitations({ check: card?.decision_check, register, required, changeId: meta.change_id, baseChangeId: baseMeta.change_id });
  return { problems, required, register };
}

function draft(register, ids) {
  const picked = itemsOf(register).filter((item) => ids.includes(item.id));
  const groups = new Set(picked.map((item) => item.group));
  const rest = new Set(itemsOf(register).filter((item) => live(item) && !groups.has(item.group)).map((item) => item.group));
  return {
    decision_check: {
      touched: picked.map((item) => ({ id: item.id, content: item.content, version: versionOf(item), how: '' })),
      not_touched: [...rest].map((group) => ({ group, why: '' })),
    },
  };
}

function main([mode, ...names]) {
  const all = () => parseRegister(fs.readFileSync(`${ROOT}${REGISTER}`, 'utf8')).data;
  if (mode === '--read') {
    for (const item of itemsOf(all()).filter((entry) => names.includes(entry.id) || names.includes(entry.group))) console.log(JSON.stringify(item, null, 2));
    return 0;
  }
  const result = inspect();
  if (mode === '--draft') {
    for (const [id, why] of result.required ?? []) console.error(`${id}：${why}`);
    console.log(JSON.stringify(draft(all(), [...names, ...(result.required?.keys() ?? [])]), null, 2));
    return 0;
  }
  if (result.error) {
    console.log(result.error);
    return 2;
  }
  for (const line of result.problems ?? []) console.log(line);
  if (result.problems?.length) {
    console.log(`共 ${result.problems.length} 項沒過。用 node ${SELF} --draft 印出要填的樣子，寫法見 docs/decisions/README.md。`);
    return 1;
  }
  console.log(result.skipped ?? '已定事項的引用通過。通過只代表寫了、版本對；「怎麼守住」是不是真的，要人看。');
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
