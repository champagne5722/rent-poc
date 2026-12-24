// S2-10（#1364）：合併前，PR 目前的內容必須有獨立審查的紀錄。
// 沒審過的內容不得合併，也不得看起來像通過（MIL-215 與 #453 的原意：合併進 dev 的內容都有人獨立審過）。
// 紀錄二選一：
//   1. CI 自動審查的留言：作者是 github-actions 機器人，本文帶標記，頁尾「審查的 commit」是目前的 head。
//   2. 主控在 PR 的留言：開頭是「【審查】」，有「審查的 commit：<hex>」（或第一行「對象 <hex>」「commit <hex>」「head <hex>」）與「結論：可以合併」或「結論：通過」，
//      作者必須是這個 repo 有寫入權限的人（OWNER、MEMBER、COLLABORATOR）。
// 審查的 commit 不是目前的 head 時，舊的審查只在 PR 自己的內容沒變時繼續算（只併入最新的 dev）：
//   比對 PR 相對 base 的實際內容（compare API 的三點比較，只看新增與刪除的行）。比不出來就要求重審。
// 合併（一般與 --auto）都檢查。base 不是 dev 的 PR 不在範圍。查不到 GitHub 時 runCheck 放行並留 github-unavailable。
// 不依賴 Claude Code。GitHub 查詢可注入，測試不連線。
import { MARKER, BOT_LOGIN, ALLOWED_BASES } from '../../ci/pr-review-core.mjs';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { startsWithMarker } from './comment-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { DEFAULT_GH_TIMEOUT_MS, GithubUnavailable, REPO as DEFAULT_REPO, ghJson, runGh } from './gh-lib.mjs';
import { parseMergeTarget } from './merge-check.mjs';

export const CHECK_ID = 'S2-10';
/** 主控在內容定稿時加這個標籤，CI 自動審查才會跑（.github/workflows/pr-review.yml）。 */
export const REVIEW_LABEL = 'ready-to-merge';
const MASTER_MARK = '【審查】';
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const MAX_COMPARE_PAGES = 3;
const PAGE_SIZE = 100;
/** 比對舊審查時，最多試幾個不同的 commit。 */
const MAX_CANDIDATES = 3;

// ---------------------------------------------------------------------------
// 留言辨識

const hex = (s) => String(s).toLowerCase();

/** CI 審查留言：回傳 { commit }（審查的 commit，頁尾寫的 12 碼），不是有效的審查回傳 null。 */
export function parseCiReview(body) {
  if (typeof body !== 'string' || body.split('\n')[0] !== MARKER) return null;
  const lines = body.split('\n');
  // 有效的審查：結論行是「沒有退回項」或「有 N 個退回項」。保留舊審查時，結論行在說明行之後。
  const head = lines[1]?.startsWith('最近一次（commit ') ? lines[2] : lines[1];
  if (!(head === '沒有退回項' || /^有 \d+ 個退回項$/.test(head ?? ''))) return null;
  // 頁尾是程式寫的。模型輸出裡的同樣文字在前面，所以取最後一個。
  const all = [...body.matchAll(/審查的 commit：`([0-9a-f]{7,40})`/g)];
  return all.length ? { commit: hex(all.at(-1)[1]) } : null;
}

/** 主控的審查留言。回傳 { commit } 或 null。 */
export function parseMasterReview(body) {
  if (!startsWithMarker(body, MASTER_MARK)) return null;
  if (!/結論：\s*(?:可以合併|通過)/.test(body)) return null;
  const line = body.match(/^審查的 commit：\s*`?([0-9a-fA-F]{7,40})`?/m) ?? body.split('\n')[0].match(/(?:對象|commit|head)\s+`?([0-9a-fA-F]{7,40})`?/);
  return line ? { commit: hex(line[1]) } : null;
}

/** 留言作者的登入名稱，去掉機器人的 [bot] 後綴（GraphQL 沒有，REST 有）。 */
const loginOf = (c) => String(c?.author?.login ?? c?.login ?? c?.user?.login ?? '').replace(/\[bot\]$/, '');

/** 這張 PR 的審查紀錄：[{ source: 'ci'|'master', commit }]，依留言順序。 */
export function reviewEvidence(comments) {
  const out = [];
  for (const c of Array.isArray(comments) ? comments : []) {
    if (loginOf(c) === BOT_LOGIN.replace(/\[bot\]$/, '')) {
      const r = parseCiReview(c.body);
      if (r) out.push({ source: 'ci', commit: r.commit });
    } else if (TRUSTED_ASSOCIATIONS.has(String(c?.authorAssociation ?? c?.author_association ?? ''))) {
      const r = parseMasterReview(c.body);
      if (r) out.push({ source: 'master', commit: r.commit });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// PR 自己的內容

/** patch 的新增與刪除的行。不含 @@ 標頭、前後文與「No newline」註記。 */
export function normalizePatch(patch) {
  return String(patch ?? '')
    .split('\n')
    .filter((l) => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---'));
}

/**
 * 兩份 compare 的檔案清單是不是同一份內容。檔案集合、狀態、改名來源相同，而且每個檔：
 * 兩邊都有 patch 時新增與刪除的行相同；沒有 patch（圖、太大）時 blob 相同。沒有任何檔時比不出來，回傳 false。
 */
export function sameOwnContent(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return false;
  const byName = new Map(b.map((f) => [f.filename, f]));
  if (byName.size !== b.length) return false;
  for (const f of a) {
    const g = byName.get(f.filename);
    if (!g || f.status !== g.status || (f.previous_filename ?? null) !== (g.previous_filename ?? null)) return false;
    if (typeof f.patch === 'string' && typeof g.patch === 'string') {
      const x = normalizePatch(f.patch);
      const y = normalizePatch(g.patch);
      if (x.length !== y.length || x.some((l, i) => l !== y[i])) return false;
    } else if (!f.sha || f.sha !== g.sha) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// GitHub 查詢（正式用）

function ghCall(args, { cwd, env = process.env }) {
  const fixed = Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) > 0 ? Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) : DEFAULT_GH_TIMEOUT_MS;
  return runGh(args, { cwd, env, timeoutMs: fixed });
}

/** 正式用的 PR 查詢。查不到丟 GithubUnavailable。已合併的 PR（試跑）用合併前的 base 當比對基準。 */
export function ghFetchPr({ selector, repo = DEFAULT_REPO, cwd, env = process.env } = {}) {
  const fixed = Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) > 0 ? Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) : DEFAULT_GH_TIMEOUT_MS;
  const v = ghJson(['pr', 'view', ...(selector ? [selector] : []), '-R', repo, '--json', 'number,state,baseRefName,headRefOid,labels,comments,mergeCommit'], { cwd, env, timeoutMs: fixed });
  if (!v || typeof v !== 'object' || Array.isArray(v) || !v.headRefOid || !v.baseRefName) throw new GithubUnavailable('gh pr view 的輸出不是預期的格式');
  let compareBase = v.baseRefName;
  if (v.state === 'MERGED' && v.mergeCommit?.oid) {
    const c = ghJson(['api', `repos/${repo}/commits/${v.mergeCommit.oid}`], { cwd, env, timeoutMs: fixed });
    compareBase = c?.parents?.[0]?.sha ?? compareBase;
  }
  return {
    number: v.number,
    state: v.state,
    base: v.baseRefName,
    compareBase,
    headSha: String(v.headRefOid).toLowerCase(),
    labels: (v.labels ?? []).map((l) => l.name),
    comments: v.comments ?? [],
  };
}

/**
 * 正式用的內容查詢：commit 相對 base 的 compare（三點比較，只含這個 commit 一側的變更）。
 * 回傳 { ok: true, files } 或 { ok: false, reason }。找不到 commit（404、422）、檔案超過 300 個時 ok 是 false，
 * 呼叫端因此要求重審。其餘失敗（逾時、網路、其他狀態）丟 GithubUnavailable。
 */
export function ghFetchOwnContent({ repo = DEFAULT_REPO, base, commit, cwd, env = process.env } = {}) {
  const files = [];
  for (let page = 1; page <= MAX_COMPARE_PAGES; page += 1) {
    const r = ghCall(['api', `repos/${repo}/compare/${base}...${commit}?per_page=${PAGE_SIZE}&page=${page}`], { cwd, env });
    if (r.error) throw new GithubUnavailable(`gh api 失敗：${r.error.code ?? 'error'}`);
    if (r.status !== 0) {
      if (/HTTP (?:404|422)|Not Found|No common ancestor/i.test(String(r.stderr ?? '') + String(r.stdout ?? ''))) return { ok: false, reason: 'not-found' };
      throw new GithubUnavailable(`gh api 失敗：${r.status}`);
    }
    let json;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      throw new GithubUnavailable('gh 輸出不是 JSON');
    }
    const batch = Array.isArray(json?.files) ? json.files : [];
    files.push(...batch);
    if (batch.length < PAGE_SIZE) return { ok: true, files };
  }
  return { ok: false, reason: 'too-many-files' };
}

// ---------------------------------------------------------------------------
// 判斷

const short = (sha) => String(sha).slice(0, 12);

function howToFix(pr) {
  return [
    '補法，二選一：',
    `1. CI 自動審查：執行 \`gh pr edit ${pr.number} --add-label ${REVIEW_LABEL}\`。標籤已經在時，必須先 \`gh pr edit ${pr.number} --remove-label ${REVIEW_LABEL}\` 再加，否則不會重審。審查約需幾分鐘，完成後 PR 會有審查留言，頁尾「審查的 commit」寫目前的 head。沒有金鑰、額度用完（留言寫「這次沒有審查」）或有 skip-ai-review 標籤時 CI 不會審，改用第 2 項。`,
    `2. 主控審查：派沒有參與實作的審查者，在 PR 留言，開頭固定是「${MASTER_MARK}」，內文有下面兩行：`,
    `   審查的 commit：${short(pr.headSha)}`,
    '   結論：可以合併（或「通過」，後面接一句理由）',
    '只併入最新的 dev、沒有改到這張 PR 自己的內容時，不必重審。審查之後有其他改動，必須重審。',
    '使用者在提示寫 `[skip-flow]` 時，得放行這一次合併。',
  ];
}

function violation(reason, pr, lines) {
  return { violation: true, reason, message: [`合併被擋下：PR #${pr.number} 沒有獨立審查的紀錄，或審查的不是目前的內容。`, ...lines, ...howToFix(pr)].join('\n') };
}

/** 判斷一張 PR。回傳 { violation, reason, message? }。 */
export async function judgeReview(pr, fetchOwnContent, opts) {
  if (!ALLOWED_BASES.includes(pr.base)) return { violation: false, reason: 'base-not-dev' };
  const head = String(pr.headSha).toLowerCase();
  const evidence = reviewEvidence(pr.comments);
  const current = evidence.find((e) => head.startsWith(e.commit));
  if (current) return { violation: false, reason: `review-ok-${current.source}` };
  if (evidence.length === 0) return violation('review-missing', pr, [`目前的 head 是 ${short(head)}，PR 上找不到 CI 的審查留言，也沒有主控的「${MASTER_MARK}」留言。`]);

  // 審查的不是目前的 head。只有 PR 自己的內容沒變（只併入最新的 dev）時，舊的審查才繼續算。
  const candidates = [...new Map(evidence.slice().reverse().map((e) => [e.commit, e])).values()].slice(0, MAX_CANDIDATES);
  const now = await fetchOwnContent({ ...opts, base: pr.compareBase ?? pr.base, commit: head });
  let compared = 0;
  if (now.ok) {
    for (const e of candidates) {
      const then = await fetchOwnContent({ ...opts, base: pr.compareBase ?? pr.base, commit: e.commit });
      if (!then.ok) continue;
      compared += 1;
      if (sameOwnContent(now.files, then.files)) return { violation: false, reason: 'review-ok-base-merge' };
    }
  }
  const seen = candidates.map((e) => `${short(e.commit)}（${e.source === 'ci' ? 'CI' : '主控'}）`).join('、');
  const lines = [`目前的 head 是 ${short(head)}，審查過的 commit 是 ${seen}。`];
  if (compared === 0) {
    lines.push('比對不出 PR 相對 base 的內容有沒有改（查不到審查過的 commit，或改動的檔太多），所以要求重審。');
    return violation('review-stale-uncomparable', pr, lines);
  }
  lines.push('審查之後，PR 自己的內容有改動，舊的審查不算。');
  return violation('review-stale', pr, lines);
}

/** S2-10 的判斷函式：{ id, evaluate }，與 runCheck、trial-run 收的檢查相同。 */
export function createReviewCheck({ fetchPr = ghFetchPr, fetchOwnContent = ghFetchOwnContent } = {}) {
  return {
    id: CHECK_ID,
    async evaluate(event) {
      const command = event?.tool_name === 'Bash' ? event.tool_input?.command : null;
      if (typeof command !== 'string') return { violation: false, reason: 'not-applicable' };
      const cwd = event.cwd || process.cwd();
      const ops = findOperations(command, (t) => (detectCheckpoint(t) === 'merge' ? 'merge' : null), { cwd });
      if (ops.length === 0) return { violation: false, reason: 'not-a-merge' };
      let last = { violation: false, reason: 'not-a-merge' };
      for (const op of ops) {
        const { selector, repo } = parseMergeTarget(op.text);
        const opts = { repo: repo ?? DEFAULT_REPO, cwd: op.cwd };
        const pr = await fetchPr({ selector, ...opts });
        const v = await judgeReview(pr, fetchOwnContent, opts);
        if (v.violation) return v;
        last = v;
      }
      return last;
    },
  };
}

export default createReviewCheck();
