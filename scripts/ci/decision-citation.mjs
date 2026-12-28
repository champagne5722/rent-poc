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
const MIN_TEXT = 8; // 「有守住」這種看不出做法的不收
const HISTORY = 50; // 往回看幾次交件檔的修改，找照抄的舊宣告

/** 線索只看產品：程式、資料庫、決策紀錄、手冊、用詞表與設計系統。測試與示範資料常寫反例，不看。 */
const PRODUCT = /^(src\/|db\/|docs\/adr\/|docs\/manual\/|GLOSSARY\.md$|PRODUCT\.md$|DESIGN\.md$)/;
const TESTS = /\.(test|spec|e2e|walk|shot|fixture)\.[a-z]+$|(^|[-/])(suite|kit|fixtures?|test-[a-z-]+)\.ts$|\/(mock-data|fixtures)\//;
const isProduct = (file) => PRODUCT.test(file) && !TESTS.test(file);
const COMMENT = /^\s*(\/\/|\/?\*|\{\/\*|--)/; // 程式註解
/** 「承租人不能登入」「免登入連結」講的是守住。不動產的「不」不是否定。 */
const NEGATED = /不(?!動產)|沒|無|免|未|非|禁|勿|拿掉|移除|拆掉|停用/;
const claims = (line) => line.toLowerCase().split(/[。；！？\n]/).filter((part) => !NEGATED.test(part));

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
 * 不必懂語意就看得出這張 PR 碰到的條目，回傳 編號 → 理由。added 是這次新增的行。
 * 線索同時看 dev 上的表，所以在同一張 PR 把線索或缺口拿掉，照樣要引用。
 */
export function requiredItems({ register, baseRegister, issue, added = [], describes = [] }) {
  const found = new Map();
  const current = new Map(itemsOf(register).map((item) => [item.id, item]));
  const mark = (id, why) => {
    if (current.has(id) && live(current.get(id)) && !found.has(id)) found.set(id, why);
  };
  const product = added.filter(({ file, line }) => isProduct(file) && line.trim() && !COMMENT.test(line));
  const files = [...new Set(product.map(({ file }) => file))];
  const lines = [
    ...product.flatMap(({ file, line }) => claims(line).map((part) => ({ at: `${file} 新增的內容`, part }))),
    ...describes.flatMap((line) => claims(line).map((part) => ({ at: '交件檔的標題或說明', part }))),
  ];

  for (const item of [...itemsOf(register), ...itemsOf(baseRegister)]) {
    if (issue && list(item.gaps).some((gap) => gap.ticket === issue)) mark(item.id, `交接議題 #${issue} 是它的缺口要做的票`);
    const file = files.find((name) => list(item.triggers?.paths).some((prefix) => name.startsWith(prefix)));
    if (file) mark(item.id, `${file} 有新增的內容`);
    for (const words of list(item.triggers?.words)) {
      const hit = lines.find(({ part }) => words.every((word) => part.includes(word.toLowerCase())));
      if (hit) mark(item.id, `${hit.at}同一句有「${words.join('」「')}」`);
    }
  }
  for (const old of itemsOf(baseRegister)) {
    const now = current.get(old.id);
    if (now && versionOf(now) !== versionOf(old)) mark(old.id, '這張 PR 改了這個決定');
  }
  return found;
}

/** 檢查宣告，回傳問題清單。oldReasons 是以前的 PR 寫過的 how。 */
export function checkCitations({ check, register, required = new Map(), changeId, baseChangeId, oldReasons = new Set() }) {
  const problems = [];
  if (text(changeId) && changeId === baseChangeId) problems.push(`交件檔還是上一張 PR 的（change_id ${changeId}），要換成這張 PR 的`);
  const declared = Array.isArray(check?.touched);
  if (!declared) problems.push('交件檔沒有 decision_check，或缺 touched 清單');
  const byId = new Map(itemsOf(register).map((item) => [item.id, item]));

  const cited = new Set();
  for (const entry of list(check?.touched)) {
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
    if (entry.content !== item.content || entry.version !== versionOf(item)) {
      problems.push(`${id}：引用的不是表上現在的版本。現在是「${item.content}」（${versionOf(item)}），重讀這一條再改`);
    }
    const how = text(entry.how);
    if (how.length < MIN_TEXT) problems.push(`${id}：how 沒寫，或短到看不出怎麼守住`);
    else if (how === item.content) problems.push(`${id}：how 只是照抄條目，要寫這張 PR 怎麼守住`);
    else if (oldReasons.has(how)) problems.push(`${id}：how 和以前的 PR 一字不差，要寫這張 PR 怎麼守住`);
  }
  for (const [id, why] of required) if (!cited.has(id)) problems.push(`${id}「${byId.get(id).content}」：沒有引用，但 ${why}`);

  // 沒有碰到任何一條時，只要列出查過哪些分類，不必寫理由。
  if (declared && check.touched.length === 0) {
    const known = [...new Set(itemsOf(register).filter(live).map((item) => item.group))];
    const checked = list(check.checked_groups);
    if (checked.length === 0) problems.push(`沒有引用任何一條，要在 checked_groups 列出查過哪些分類（${known.join('、')}）`);
    for (const group of checked) if (!known.includes(group)) problems.push(`分類「${group}」不在表上（有：${known.join('、')}）`);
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

/** 以前的 PR 寫過的 how，用來擋換了 change_id 卻照抄的舊宣告。 */
function reasonsBefore(commit) {
  const files = ['gate2-spec-knowledge.json', 'short-card.json'].map((name) => `${CURRENT}/${name}`);
  const patch = git('log', '-n', String(HISTORY), '--format=', '--no-color', '--no-ext-diff', '-p', '-U0', commit, '--', ...files);
  return new Set([...patch.matchAll(/^\+\s*"how": ("(?:\\.|[^"\\])*")/gm)].map(([, how]) => text(JSON.parse(how))));
}

/**
 * 這張 PR 是不是在關卡併入 dev 之前就開了。是的話只提醒、不擋。
 * CI 用 GitHub 給的開 PR 時間；本機沒有這個時間，用分支上最早的 commit 代替。
 */
function openedBeforeGate(env) {
  const dev = env.DECISION_BASE || 'origin/dev';
  const started = tryGit('log', '--first-parent', '-m', '--diff-filter=A', '--format=%cI', dev, '--', SELF)?.trim().split('\n').at(-1);
  if (!started) return false; // dev 上還沒有關卡：就是帶它進來的這張 PR
  const event = env.GITHUB_EVENT_PATH && fs.existsSync(env.GITHUB_EVENT_PATH) ? JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : null;
  const times = event?.pull_request?.created_at ? [event.pull_request.created_at] : git('log', '--no-merges', '--format=%cI', `${dev}..HEAD`).split('\n').filter(Boolean);
  return times.some((time) => Date.parse(time) < Date.parse(started));
}

/** 讀目前分支的宣告並檢查。回傳 { problems, required }；只提醒時多一個 reminder；沒有檢查時是 { skipped } 或 { error }。 */
export function inspect(env = process.env) {
  const base = readBase();
  if (base.error) return { error: base.error };
  if (git('diff', '--no-renames', '--name-only', base.commit) === '') return { skipped: '和 dev 沒有差異，沒有要宣告的改動' };

  const { data: register, problems: broken } = parseRegister(fs.readFileSync(`${ROOT}${REGISTER}`, 'utf8'));
  if (!register) return { problems: broken };
  const meta = readJson(`${CURRENT}/change-meta.json`) ?? {};
  const baseMeta = JSON.parse(tryGit('show', `${base.commit}:${CURRENT}/change-meta.json`) ?? '{}');
  const major = meta.mode === 'major';
  const card = readJson(`${CURRENT}/${major ? 'gate2-spec-knowledge.json' : 'short-card.json'}`);
  const required = requiredItems({
    register,
    baseRegister: base.raw ? parseRegister(base.raw).data : null,
    issue: issueNumber(meta.handoff_issue),
    added: addedLines(git('diff', '--no-renames', '--no-color', '--no-ext-diff', '-U0', base.commit)),
    describes: [meta.title, major ? card?.spec_summary : card?.change_summary].map(text).filter(Boolean),
  });
  const problems = checkCitations({
    check: card?.decision_check,
    register,
    required,
    changeId: meta.change_id,
    baseChangeId: baseMeta.change_id,
    oldReasons: reasonsBefore(base.commit),
  });
  return { problems, required, ...(problems.length > 0 && openedBeforeGate(env) ? { reminder: '這張 PR 在關卡併入之前就開了，下面只提醒，不擋' } : {}) };
}

function draft(register, ids) {
  const touched = itemsOf(register)
    .filter((item) => ids.includes(item.id))
    .map((item) => ({ id: item.id, content: item.content, version: versionOf(item), how: '' }));
  return { decision_check: touched.length > 0 ? { touched } : { touched, checked_groups: [] } };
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
  if (result.reminder) console.log(result.reminder);
  for (const line of result.problems ?? []) console.log(line);
  if (result.problems?.length) {
    console.log(`共 ${result.problems.length} 項。用 node ${SELF} --draft 印出要填的樣子，寫法見 docs/decisions/README.md。`);
    return result.reminder ? 0 : 1;
  }
  console.log(result.skipped ?? '已定事項的引用通過。通過只代表寫了、版本對；「怎麼守住」是不是真的，要人看。');
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
