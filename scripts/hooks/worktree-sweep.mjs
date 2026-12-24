// 工作資料夾與分支的殘留清單、清一個（#1019）。
// 用法（經 npm script）：
//   npm run worktree:list [-- --github]   只讀清單。--github 才查 PR 已關閉但沒合併的遠端分支（要網路）。
//   npm run worktree:clean -- <路徑>       清一個：全部條件符合才移除它並刪掉它的本機分支。沒有「全部」的寫法。
//
// 「可清」的條件，全部成立才可清：
//   不在保留清單；沒有鎖定；分支不是 dev、demo、main；分支已併入 origin/dev；分支有自己的提交（頂端不在
//   origin/dev 的第一親代線上）；本機與遠端分支同一個 commit 或沒有遠端；沒有行程的工作目錄在裡面；
//   `git status --porcelain --ignored` 沒有未提交的檔案，被忽略的檔案只有 REBUILDABLE_IGNORED 的（可以重建的）項目；保留清單與別的工作資料夾也要沒問題。查不到行程、查不到狀態時一律當成「不能清」。
// 主工作目錄永遠不動。程式不移除別的對話的工作資料夾：清單只說「符合條件」，要不要清由指定路徑的人負責。
// 不 fetch、不刪遠端分支、不結束行程、不啟動或停止 Docker。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `gh pr list` 一次查的 PR 筆數上限；查到剛好這個數量時，更早的可能沒列出。 */
export const GH_PR_LIMIT = 500;
const DEFAULT_GIT_TIMEOUT_MS = 20000;
const PROTECTED_BRANCHES = new Set(['dev', 'demo', 'main']);

/**
 * 被 git 忽略、但清掉也不會丟東西的項目（路徑相對於工作資料夾根目錄；資料夾以 / 結尾）。
 * 這裡只放可以重建的東西。不可重建的（.scratch/、.env*、data/、.claude/settings.local.json、CLAUDE.local.md、*.pem）
 * 一律不得加進來；有疑問就不加，認不得的被忽略檔會擋下清理。
 */
export const REBUILDABLE_IGNORED = {
  // 完整相對路徑。
  exact: new Set(['node_modules/', 'scripts/ci/review-deps/node_modules/', '.next/', 'out/', 'build/', 'coverage/', 'e2e-results/', 'walkthrough-out/', 'map-shots-out/', 'listing-photos-out/', 'playwright-report/', 'vitest-report.json', 'next-env.d.ts', '.claude/skill-flow-loads/']),
  // 根目錄下 `.next-` 開頭的資料夾。
  rootDirPrefix: ['.next-'],
  // 任何位置的檔名或資料夾名。
  baseNames: [/^\.DS_Store$/, /^__pycache__\/?$/, /\.tsbuildinfo$/, /^npm-debug\.log/, /^yarn-debug\.log/, /^yarn-error\.log/, /^\.pnpm-debug\.log/],
  // 這個資料夾底下被忽略的 png。
  pngUnder: 'e2e/screenshots/',
};

/** 單一項目本身是不是白名單（不往裡面看）。 */
function matchesRebuildable(rel) {
  const r = REBUILDABLE_IGNORED;
  if (r.exact.has(rel)) return true;
  if (r.rootDirPrefix.some((p) => rel.startsWith(p) && rel.indexOf('/') === rel.length - 1)) return true;
  const base = rel.replace(/\/$/, '').split('/').pop();
  if (r.baseNames.some((re) => re.test(base))) return true;
  return rel.startsWith(r.pngUnder) && !rel.endsWith('/') && rel.endsWith('.png');
}

/**
 * 工作資料夾 dir 裡被忽略的項目 rel 是不是可以重建的。
 * git 會把整個被忽略的資料夾收合成一項（例如 `e2e/`）；收合的資料夾不在白名單時，逐一確認裡面每一項。
 */
/** 展開被忽略的資料夾時超過期限。collect 接住它，把那個工作資料夾判成「時間不夠，沒有檢查完」。 */
export class DeadlineError extends Error {}

export function isRebuildableIgnored(rel, dir, { deadline, now = Date.now } = {}) {
  if (matchesRebuildable(rel)) return true;
  if (!rel.endsWith('/')) return false;
  if (deadline && now() >= deadline) throw new DeadlineError('展開被忽略的資料夾超過期限');
  let entries;
  try {
    entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return false;
  }
  for (const ent of entries) {
    if (!isRebuildableIgnored(`${rel}${ent.name}${ent.isDirectory() ? '/' : ''}`, dir, { deadline, now })) return false;
  }
  return true;
}

/** `git worktree remove` 的逾時：含 node_modules 的資料夾約 1.3 GB，刪除要花的時間遠超過一般 git 指令。 */
export const REMOVE_TIMEOUT_MS = 10 * 60 * 1000;

/** execFileSync 因逾時而丟出的錯誤。 */
export function isTimeoutError(e) {
  return Boolean(e) && (e.code === 'ETIMEDOUT' || (e.killed === true && e.signal === 'SIGTERM'));
}

const KEEP_FILE = path.join(HERE, 'worktree-keep.json');

function real(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

function inside(child, root) {
  return child === root || child.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function exec(cmd, args, { cwd, timeout = 20000 } = {}) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

/** 預設的行程查詢：回傳所有行程的工作目錄；查不到（沒有 lsof、逾時、沒有輸出）回傳 null。 */
export function defaultLsof({ timeout = 10000 } = {}) {
  const r = spawnSync('lsof', ['-a', '-d', 'cwd', '-Fpn'], { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
  const out = r.stdout ?? '';
  const dirs = new Set();
  for (const line of out.split('\n')) if (line.startsWith('n')) dirs.add(line.slice(1));
  if (r.error || dirs.size === 0) return null;
  return [...dirs];
}

/** 預設的容器查詢（唯讀）。Docker 沒開或逾時回傳 null。 */
export function defaultDocker() {
  const r = spawnSync('docker', ['ps', '--format', '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}'], { encoding: 'utf8', timeout: 5000 });
  if (r.error || r.status !== 0) return null;
  return r.stdout.split('\n').filter(Boolean);
}

/** 預設的 PR 查詢（只在 --github 時呼叫）。查不到回傳 null。 */
export function defaultGh(cwd) {
  const r = spawnSync('gh', ['pr', 'list', '--state', 'all', '--limit', String(GH_PR_LIMIT), '--json', 'number,headRefName,state,mergedAt'], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.error || r.status !== 0) return null;
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
}

/** 殘留行程清單：沿用 scripts/heavy-orphans.sh（#1006），不重寫比對規則。 */
export function defaultHeavyOrphans() {
  const r = spawnSync('bash', [path.join(HERE, '..', 'heavy-orphans.sh')], { encoding: 'utf8', timeout: 10000 });
  if (r.error) return '（查不到）';
  return (r.stdout ?? '').trim();
}

/**
 * 讀一份保留清單。回傳 { entries, error }。
 * 只有檔案不存在才當成空清單；解析失敗、`keep` 不是陣列、任何項目沒有字串的 `path` 都是 error。
 */
function readKeepFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { entries: [], error: null };
    return { entries: [], error: `${file}：讀不到（${String(e.message).split('\n')[0]}）` };
  }
  let j;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return { entries: [], error: `${file}：JSON 解析失敗（${String(e.message).split('\n')[0]}）` };
  }
  if (j === null || typeof j !== 'object' || !Array.isArray(j.keep)) return { entries: [], error: `${file}：缺少陣列 keep` };
  const bad = j.keep.findIndex((k) => k === null || typeof k !== 'object' || typeof k.path !== 'string');
  if (bad !== -1) return { entries: [], error: `${file}：keep 第 ${bad + 1} 項沒有字串的 path` };
  return { entries: j.keep, error: null };
}

/** 保留清單：這支程式自己的那份，加上主工作目錄的那份（取聯集）。任何一份讀不懂就整體算讀不懂。 */
function loadKeep(main, files) {
  const list = files ?? [KEEP_FILE, path.join(main, 'scripts', 'hooks', 'worktree-keep.json')];
  const entries = [];
  const errors = [];
  for (const f of list) {
    const r = readKeepFile(f);
    entries.push(...r.entries);
    if (r.error) errors.push(r.error);
  }
  return { entries, error: errors.length ? errors.join('；') : null };
}

function parseWorktrees(text) {
  const list = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice(9), head: '', branch: null, locked: false, lockReason: '', prunable: false, detached: false };
      list.push(cur);
    } else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'detached') cur.detached = true;
    else if (line.startsWith('locked')) {
      cur.locked = true;
      cur.lockReason = line.slice(6).trim();
    } else if (line.startsWith('prunable')) cur.prunable = true;
  }
  return list;
}

/**
 * 蒐集資料並判斷每個工作資料夾。
 * deps：cwd、git、lsof、keep、docker、gh、heavyOrphans，都可替換（測試與 CI 不依賴真的 lsof）。
 * opts：github（要不要查 PR）、deadline（毫秒時間戳，超過就不再做昂貴的檢查）、quick（只做判斷可清所需的事，hook 用）、
 *       onlyWorktrees（只判斷工作資料夾，不整理分支、容器與行程；hook 與清一個用）。
 */
export function collect(deps = {}, opts = {}) {
  const cwd = deps.cwd ?? process.cwd();
  const rawGit = deps.git ?? ((args, o = {}) => exec('git', args, { cwd: o.cwd ?? cwd, timeout: o.timeout }));
  // 有時間預算（quick 的掛鉤）時，每個 git 指令的逾時都不超過剩餘的時間。
  const now = deps.now ?? Date.now;
  const git = (args, o = {}) => {
    const base = o.timeout ?? DEFAULT_GIT_TIMEOUT_MS;
    const timeout = opts.deadline ? Math.max(1, Math.min(base, opts.deadline - now())) : base;
    return rawGit(args, { ...o, timeout });
  };
  const wtText = git(['worktree', 'list', '--porcelain']);
  const all = parseWorktrees(wtText);
  if (all.length === 0) throw new Error('查不到工作資料夾');
  const main = all[0].path;

  const refs = new Map();
  for (const line of git(['for-each-ref', '--format=%(refname)\t%(objectname)\t%(committerdate:short)', 'refs/heads', 'refs/remotes/origin']).split('\n')) {
    if (!line) continue;
    const [name, sha, date] = line.split('\t');
    refs.set(name, { sha, date });
  }
  const devRef = refs.get('refs/remotes/origin/dev');
  let firstParent = null;
  let merged = null;
  let originDevError = null;
  if (!devRef) originDevError = '查不到 origin/dev';
  else {
    try {
      firstParent = new Set(git(['rev-list', '--first-parent', 'refs/remotes/origin/dev']).split('\n').filter(Boolean));
      merged = new Set(git(['for-each-ref', '--merged', 'refs/remotes/origin/dev', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']).split('\n').filter(Boolean));
    } catch (e) {
      originDevError = `查不到 origin/dev 的歷史：${String(e.message).split('\n')[0]}`;
    }
  }

  const keepInfo = deps.keep ? { entries: deps.keep, error: null } : loadKeep(main, deps.keepFiles);
  const keepEntries = keepInfo.entries;
  const keepMap = new Map(keepEntries.map((k) => [real(path.resolve(main, k.path)), k.reason ?? '']));

  // 行程查詢只做一次，而且晚一點才做（沒有任何工作資料夾需要時不查）。
  let procs;
  let procsLoaded = false;
  const getProcs = () => {
    if (procsLoaded) return procs;
    procsLoaded = true;
    try {
      // 有時間預算時，行程查詢的逾時不超過剩餘的時間。
      const base = opts.quick ? 4000 : 10000;
      const timeout = opts.deadline ? Math.max(1, Math.min(base, opts.deadline - now())) : base;
      const r = deps.lsof ? deps.lsof({ timeout }) : defaultLsof({ timeout });
      procs = Array.isArray(r) ? r.map(real) : null;
    } catch {
      procs = null;
    }
    return procs;
  };

  const worktrees = [];
  for (const wt of all.slice(1)) {
    const dir = real(wt.path);
    const w = { path: wt.path, realPath: dir, branch: wt.branch, reasons: [], cleanable: false, registered: false, locked: wt.locked };
    worktrees.push(w);
    if (keepInfo.error) w.reasons.push(`保留清單讀不懂，所有工作資料夾都不清：${keepInfo.error}`);
    for (const other of all) {
      const otherReal = real(other.path);
      if (otherReal !== dir && inside(otherReal, dir)) w.reasons.push(`裡面有別的工作資料夾：${other.path}`);
    }
    if (keepMap.has(dir)) {
      w.registered = true;
      w.reasons.push(`保留清單：${keepMap.get(dir) || '（沒寫理由）'}`);
    }
    if (wt.locked) w.reasons.push(`鎖定中${wt.lockReason ? `（${wt.lockReason}）` : ''}`);
    if (wt.prunable || !fs.existsSync(wt.path)) {
      w.reasons.push('資料夾不存在（用 git worktree prune 處理，這支程式不動）');
    }
    if (!wt.branch) w.reasons.push('分離 HEAD，沒有分支');
    else if (PROTECTED_BRANCHES.has(wt.branch)) w.reasons.push(`分支 ${wt.branch} 一律不動`);
    else if (originDevError) w.reasons.push(originDevError);
    else {
      const local = refs.get(`refs/heads/${wt.branch}`);
      if (!local) w.reasons.push('查不到本機分支');
      else {
        if (!merged.has(`refs/heads/${wt.branch}`)) w.reasons.push('分支還沒併入 origin/dev');
        else if (firstParent.has(local.sha)) w.reasons.push('分支停在 dev 主線上，沒有自己的提交（可能是剛開始的工作）');
        const remote = refs.get(`refs/remotes/origin/${wt.branch}`);
        if (remote && remote.sha !== local.sha) w.reasons.push('本機與遠端分支不是同一個 commit');
      }
    }
    // 昂貴的檢查：前面都沒有擋下，或不是 quick 模式時才做（清單要列全部原因）。
    const expensiveOk = !opts.deadline || now() < opts.deadline;
    if (w.reasons.length === 0 || !opts.quick) {
      if (!expensiveOk) {
        w.reasons.push('時間不夠，沒有檢查完');
      } else {
        const p = getProcs();
        if (p === null) w.reasons.push('查不到行程，當成不能清');
        else if (p.some((c) => inside(c, dir))) w.reasons.push('有行程的工作目錄在裡面');
        if (fs.existsSync(wt.path)) {
          try {
            const st = git(['--no-optional-locks', 'status', '--porcelain', '--ignored', '--untracked-files=normal'], { cwd: wt.path });
            const lines = st.split('\n').filter((l) => l !== '');
            if (lines.some((l) => !l.startsWith('!! '))) w.reasons.push('有未提交的檔案');
            const blocked = [];
            let ranOut = false;
            for (const rel of lines.filter((l) => l.startsWith('!! ')).map((l) => l.slice(3))) {
              try {
                if (!isRebuildableIgnored(rel, wt.path, { deadline: opts.deadline, now })) blocked.push(rel);
              } catch (e) {
                if (!(e instanceof DeadlineError)) throw e;
                ranOut = true;
                break;
              }
            }
            if (blocked.length) w.reasons.push(`有被忽略但不能重建的檔案，清掉會遺失：${blocked.join('、')}`);
            if (ranOut) w.reasons.push('時間不夠，沒有檢查完');
          } catch {
            w.reasons.push('查不到工作區狀態，當成不能清');
          }
        }
      }
    }
    w.cleanable = w.reasons.length === 0;
  }

  const result = { main, worktrees, localMerged: [], localUnmerged: [], localOnMainline: [], remoteMerged: [], remoteUnmerged: [], remoteOnMainline: [], closedPrs: null, containers: null, orphans: '', originDevError, notes: [] };
  if (opts.onlyWorktrees) return result;

  const checkedOut = new Map(all.map((x) => [x.branch, x.path]));
  for (const [ref, { sha, date }] of refs) {
    if (ref.startsWith('refs/heads/')) {
      const name = ref.slice('refs/heads/'.length);
      if (PROTECTED_BRANCHES.has(name)) continue;
      const item = { name, date, checkedOutAt: checkedOut.get(name) ?? null };
      if (originDevError) result.localUnmerged.push(item);
      else if (firstParent.has(sha)) result.localOnMainline.push(item);
      else if (merged.has(ref)) result.localMerged.push(item);
      else result.localUnmerged.push(item);
    } else if (ref.startsWith('refs/remotes/origin/')) {
      const name = ref.slice('refs/remotes/'.length);
      const short = name.slice('origin/'.length);
      if (short === 'HEAD' || PROTECTED_BRANCHES.has(short)) continue;
      const item = { name, date };
      if (originDevError) result.remoteUnmerged.push(item);
      else if (firstParent.has(sha)) result.remoteOnMainline.push(item);
      else if (merged.has(ref)) result.remoteMerged.push(item);
      else result.remoteUnmerged.push(item);
    }
  }

  if (opts.github) {
    let prs = null;
    try {
      prs = deps.gh ? deps.gh() : defaultGh(cwd);
    } catch {
      prs = null;
    }
    if (!Array.isArray(prs)) result.notes.push('查不到 GitHub，PR 已關閉但沒合併的遠端分支沒有列出');
    else {
      if (prs.length >= GH_PR_LIMIT) result.notes.push(`只查了最新 ${GH_PR_LIMIT} 筆 PR，更早的 PR 可能沒列出，PR 已關閉但沒合併的遠端分支可能不齊`);
      const latest = new Map();
      for (const pr of prs) {
        const cur = latest.get(pr.headRefName);
        if (!cur || pr.number > cur.number) latest.set(pr.headRefName, pr);
      }
      result.closedPrs = [];
      for (const [ref] of refs) {
        if (!ref.startsWith('refs/remotes/origin/')) continue;
        const short = ref.slice('refs/remotes/origin/'.length);
        const pr = latest.get(short);
        if (pr && pr.state === 'CLOSED' && !pr.mergedAt) result.closedPrs.push({ name: `origin/${short}`, pr: pr.number });
      }
    }
  }

  try {
    const c = deps.docker ? deps.docker() : defaultDocker();
    result.containers = Array.isArray(c) ? c : null;
  } catch {
    result.containers = null;
  }
  try {
    result.orphans = deps.heavyOrphans ? deps.heavyOrphans() : defaultHeavyOrphans();
  } catch {
    result.orphans = '（查不到）';
  }
  return result;
}

/**
 * 清一個。target 是工作資料夾的路徑（絕對，或相對於 cwd）。
 * 重新判斷一次，全部條件符合才移除。回傳 { ok, reasons, ... }；ok 為 false 時沒有動任何東西。
 * 不用 --force：git 自己也會拒絕鎖定或有未提交檔案的工作資料夾。
 * 不 unlock：鎖定的一律不清，所以沒有需要解鎖的情況；不替別人解鎖。
 */
export function cleanOne(target, deps = {}) {
  const cwd = deps.cwd ?? process.cwd();
  if (typeof target !== 'string' || target === '') return { ok: false, reasons: ['沒有指定路徑'] };
  let data;
  try {
    data = collect(deps, { onlyWorktrees: true });
  } catch (e) {
    return { ok: false, reasons: [`查不到工作資料夾清單：${String(e.message).split('\n')[0]}`] };
  }
  const want = real(path.resolve(cwd, target));
  if (want === real(data.main)) return { ok: false, reasons: ['這是主工作目錄，一律不動'] };
  const w = data.worktrees.find((x) => x.realPath === want);
  if (!w) return { ok: false, reasons: [`${target} 不是這個 repo 的工作資料夾`] };
  if (!w.cleanable) return { ok: false, target: w.path, reasons: w.reasons };
  const git = deps.git ?? ((args, o = {}) => exec('git', args, { cwd: o.cwd ?? cwd, timeout: o.timeout }));
  // 移除前再查一次行程：從判斷到現在可能有行程進了這個資料夾。查不到也不移除。
  let procsNow;
  try {
    const r = deps.lsof ? deps.lsof({ timeout: 10000 }) : defaultLsof();
    procsNow = Array.isArray(r) ? r.map(real) : null;
  } catch {
    procsNow = null;
  }
  if (procsNow === null) return { ok: false, target: w.path, reasons: ['移除前再查行程時查不到，當成不能清'] };
  if (procsNow.some((c) => inside(c, w.realPath))) return { ok: false, target: w.path, reasons: ['移除前再查行程時，有行程的工作目錄在裡面'] };
  // 最後一刻再確認分支還是已併入（遠端與本機的狀態可能剛變）。
  try {
    git(['merge-base', '--is-ancestor', `refs/heads/${w.branch}`, 'refs/remotes/origin/dev'], { cwd: data.main });
  } catch {
    return { ok: false, target: w.path, reasons: ['分支已不在 origin/dev 之內'] };
  }
  try {
    git(['worktree', 'remove', w.path], { cwd: data.main, timeout: REMOVE_TIMEOUT_MS });
  } catch (e) {
    if (isTimeoutError(e)) {
      return { ok: false, timedOut: true, target: w.path, reasons: [`git worktree remove 逾時（超過 ${REMOVE_TIMEOUT_MS / 60000} 分鐘）：資料夾可能只刪了一部分，本機分支沒有刪；要人工查看 ${w.path}`] };
    }
    return { ok: false, timedOut: false, target: w.path, reasons: [`git worktree remove 拒絕：${String(e.stderr || e.message).trim().split('\n')[0]}`] };
  }
  let branchDeleted = false;
  let branchError = null;
  try {
    // 上面已確認是 origin/dev 的祖先；主工作目錄的 HEAD 不一定包含它，所以用 -D。
    git(['branch', '-D', w.branch], { cwd: data.main });
    branchDeleted = true;
  } catch (e) {
    branchError = String(e.stderr || e.message).trim().split('\n')[0];
  }
  return { ok: true, target: w.path, branch: w.branch, removed: true, branchDeleted, branchError, reasons: [] };
}

const section = (title, items, fmt) => (items.length === 0 ? [`${title}：沒有`] : [`${title}（${items.length}）：`, ...items.map(fmt)]);

export function formatList(d) {
  const out = [];
  const clean = d.worktrees.filter((w) => w.cleanable);
  const registered = d.worktrees.filter((w) => w.registered);
  const keep = d.worktrees.filter((w) => !w.cleanable && !w.registered);
  out.push(`主工作目錄（不動）：${d.main}`);
  out.push('資料以本機已知的 origin 為準，沒有 fetch。');
  out.push('');
  out.push(...section('可清的工作資料夾（符合全部條件；只清自己用的，清之前先確認不是別的對話在用）', clean, (w) => `  ${w.path}  ${w.branch}\n    清：npm run worktree:clean -- ${w.path}`));
  out.push(...section('要留的工作資料夾', keep, (w) => `  ${w.path}  ${w.branch ?? '（分離 HEAD）'}\n    原因：${w.reasons.join('；')}`));
  out.push(...section('登記保留的工作資料夾', registered, (w) => `  ${w.path}  ${w.branch ?? '（分離 HEAD）'}\n    ${w.reasons.join('；')}`));
  out.push('');
  const loc = (b) => `  ${b.name}  ${b.date}${b.checkedOutAt ? `  （工作資料夾 ${b.checkedOutAt} 使用中）` : ''}`;
  out.push(...section('本機分支：已併入 dev 但沒刪', d.localMerged, loc));
  out.push(...section('本機分支：還沒併入 dev', d.localUnmerged, loc));
  out.push(`本機分支：停在 dev 主線上、沒有自己的提交：${d.localOnMainline.length} 個${d.localOnMainline.length ? `（${d.localOnMainline.map((b) => b.name).join('、')}）` : ''}`);
  out.push('');
  out.push(...section('遠端分支：已併入 dev 但沒刪', d.remoteMerged, (b) => `  ${b.name}  ${b.date}`));
  out.push(...section('遠端分支：還沒併入 dev', d.remoteUnmerged, (b) => `  ${b.name}  ${b.date}`));
  if (d.closedPrs === null) out.push('遠端分支：PR 已關閉但沒合併：沒有查（加 --github 才查）');
  else out.push(...section('遠端分支：PR 已關閉但沒合併', d.closedPrs, (b) => `  ${b.name}  PR #${b.pr}`));
  for (const n of d.notes) out.push(`注意：${n}`);
  out.push('');
  out.push('殘留行程（scripts/heavy-orphans.sh，只列不收）：');
  out.push(d.orphans ? d.orphans.split('\n').map((l) => `  ${l}`).join('\n') : '  （沒有輸出）');
  out.push('容器（docker ps，唯讀）：');
  if (d.containers === null) out.push('  略過（Docker 沒開、逾時或查不到）');
  else if (d.containers.length === 0) out.push('  沒有執行中的容器');
  else out.push(...d.containers.map((l) => `  ${l.replace(/\t/g, '  ')}`));
  return out.join('\n');
}

function cli(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'list') {
    const unknown = rest.filter((a) => a !== '--github');
    if (unknown.length) {
      process.stderr.write(`不認得的參數：${unknown.join(' ')}\n用法：npm run worktree:list [-- --github]\n`);
      return 2;
    }
    try {
      process.stdout.write(`${formatList(collect({}, { github: rest.includes('--github') }))}\n`);
      return 0;
    } catch (e) {
      process.stderr.write(`清單失敗：${String(e.message).split('\n')[0]}\n`);
      return 1;
    }
  }
  if (cmd === 'clean') {
    if (rest.length !== 1 || rest[0].startsWith('-')) {
      process.stderr.write('用法：npm run worktree:clean -- <工作資料夾的路徑>\n一次只清一個，沒有「全部」的寫法。\n');
      return 2;
    }
    const r = cleanOne(rest[0]);
    if (!r.ok) {
      process.stderr.write(`沒有清，也沒有動任何東西：${rest[0]}\n${r.reasons.map((x) => `  - ${x}`).join('\n')}\n`);
      return 1;
    }
    process.stdout.write(`已移除工作資料夾 ${r.target}\n${r.branchDeleted ? `已刪除本機分支 ${r.branch}` : `本機分支 ${r.branch} 沒有刪：${r.branchError}`}\n遠端分支沒有動。\n`);
    return r.branchDeleted ? 0 : 1;
  }
  process.stderr.write('用法：\n  npm run worktree:list [-- --github]\n  npm run worktree:clean -- <路徑>\n');
  return 2;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  process.exitCode = cli(process.argv.slice(2));
}
