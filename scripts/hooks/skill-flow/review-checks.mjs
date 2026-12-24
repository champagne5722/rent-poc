// S2-10（#1364）：合併前，PR 目前的內容必須有獨立審查的紀錄。
// 沒審過的內容不得合併，也不得看起來像通過（MIL-215 與 #453 的原意：合併進 dev 的內容都有人獨立審過）。
// 紀錄二選一：
//   1. CI 自動審查的留言：作者是 github-actions 機器人，本文帶標記，頁尾「審查的 commit」是目前的 head。
//   2. 主控在 PR 的留言：開頭是「【審查】」，行首有「審查的 commit：<hex>」與行首「結論：可以合併」或「結論：通過」
//      （舊寫法：第一行寫「對象／commit／head <hex>」與「結論：…」，同樣只認通過），作者必須是有寫入權限的人。
//      結論那一行只能是「可以合併」或「通過」，後面只接行尾或標點加說明；任何一行行首的「結論：」不是通過就不算通過。
//   同一個 commit 較晚的主控否定結論，撤銷先前的通過（CI 或主控的都算）。
// 審查的 commit 不是目前的 head 時，舊的審查只在 PR 自己的內容沒變時繼續算（只併入最新的 dev）：
//   比對 PR 相對 base 的實際內容（compare API 的三點比較，含前後文，只去掉 @@ 的行號與函式名稱）。比不出來就要求重審。
// 合併（一般與 --auto）都檢查。base 不是 dev 的 PR 不在範圍。
// 解析不出合併目標（變數編號、-R 沒有編號、gh 回找不到或其他失敗）時擋下，要求寫 PR 編號。
// 只有連線失敗與逾時（含時間總額用完）才放行並由 runCheck 留 github-unavailable。
// 不依賴 Claude Code。GitHub 查詢可注入，測試不連線。
import { MARKER, BOT_LOGIN, ALLOWED_BASES } from '../../ci/pr-review-core.mjs';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { startsWithMarker } from './comment-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { DEFAULT_GH_TIMEOUT_MS, GithubUnavailable, runGh } from './gh-lib.mjs';
import { parseMergeTarget } from './merge-check.mjs';

export const CHECK_ID = 'S2-10';
/** 主控在內容定稿時加這個標籤，CI 自動審查才會跑（.github/workflows/pr-review.yml）。 */
export const REVIEW_LABEL = 'ready-to-merge';
const MASTER_MARK = '【審查】';
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
/** compare API 的 files 最多回 300 個（只在第 1 頁，第 2 頁是空的）。達到這個數量就不知道有沒有被截斷。 */
export const COMPARE_FILE_LIMIT = 300;
/** 比對舊審查時，最多試幾個不同的 commit。 */
const MAX_CANDIDATES = 3;

/** gh 查不到目標 PR，或回了無法判斷的失敗：擋下合併，要求寫 PR 編號。 */
export class ReviewTargetError extends Error {}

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

/** 結論那一行：「結論：」後面只能是「可以合併」或「通過」，再接行尾，或標點加說明。 */
const PASS_CONCLUSION = /^結論：[ \t]*(?:可以合併|通過)(?:[ \t]*$|[，。；：、,.;:（(])/;

const sameCommit = (a, b) => Boolean(a) && Boolean(b) && (a.startsWith(b) || b.startsWith(a));

/**
 * 主控的審查留言。回傳 { commit, pass }，不是審查留言（沒有標記、沒有 commit、沒有結論、commit 不一致）回傳 null。
 * commit：行首「審查的 commit：<hex>」；沒有這一行時，用第一行的「對象／commit／head <hex>」（舊寫法）。
 * pass：每一個結論都是通過。結論取每一行行首的「結論：」，加上第一行裡的「結論：」。行中或引用裡的不算。
 */
export function parseMasterReview(body) {
  if (!startsWithMarker(body, MASTER_MARK)) return null;
  const lines = body.split('\n');
  const found = [...new Set(lines.map((l) => l.match(/^審查的 commit：[ \t]*`?([0-9a-fA-F]{7,40})`?(?![0-9A-Za-z])/)?.[1]).filter(Boolean).map(hex))];
  if (found.length > 1 && !found.every((c) => sameCommit(c, found[0]))) return null;
  let commit = found[0];
  if (!commit) {
    const legacy = lines[0].match(/(?:對象|commit|head)\s+`?([0-9a-fA-F]{7,40})`?(?![0-9A-Za-z])/);
    commit = legacy ? hex(legacy[1]) : null;
  }
  if (!commit) return null;
  const conclusions = lines.filter((l) => l.startsWith('結論：'));
  const inline = lines[0].indexOf('結論：');
  if (inline > 0) conclusions.push(lines[0].slice(inline));
  if (conclusions.length === 0) return null;
  return { commit, pass: conclusions.every((c) => PASS_CONCLUSION.test(c)) };
}

/** 留言作者的登入名稱，去掉機器人的 [bot] 後綴（GraphQL 沒有，REST 有）。 */
const loginOf = (c) => String(c?.author?.login ?? c?.login ?? c?.user?.login ?? '').replace(/\[bot\]$/, '');

/** 這張 PR 的審查紀錄：[{ source: 'ci'|'master', commit, pass }]，依留言順序。CI 的紀錄一律是通過。 */
export function reviewEvidence(comments) {
  const out = [];
  for (const c of Array.isArray(comments) ? comments : []) {
    if (loginOf(c) === BOT_LOGIN.replace(/\[bot\]$/, '')) {
      const r = parseCiReview(c.body);
      if (r) out.push({ source: 'ci', commit: r.commit, pass: true });
    } else if (TRUSTED_ASSOCIATIONS.has(String(c?.authorAssociation ?? c?.author_association ?? ''))) {
      const r = parseMasterReview(c.body);
      if (r) out.push({ source: 'master', commit: r.commit, pass: r.pass });
    }
  }
  return out;
}

/**
 * 一個 commit 的審查狀態。同一個 commit（縮寫長度可以不同）的紀錄依留言順序走：通過設成 pass，主控的否定設成 revoked。
 * 回傳 { state: 'pass'|'revoked'|null, source }。source 是最後一筆通過的來源。
 */
function stateOf(evidence, commit) {
  let state = null;
  let source = null;
  for (const e of evidence) {
    if (!sameCommit(e.commit, commit)) continue;
    if (e.pass) {
      state = 'pass';
      source = e.source;
    } else state = 'revoked';
  }
  return { state, source };
}

// ---------------------------------------------------------------------------
// PR 自己的內容

/**
 * patch 的行，用來比對 PR 自己的內容。@@ 行只留「@@」（行號與後面帶的函式名稱，dev 改到別處也會變），
 * 其餘的行原樣保留：新增、刪除與前後文。patch 從 @@ 開始，沒有檔頭，所以開頭是「---」「+++」的行是內容，不過濾。
 */
export function normalizePatch(patch) {
  const lines = String(patch ?? '').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((l) => (l.startsWith('@@') ? '@@' : l));
}

/**
 * 兩份 compare 的檔案清單是不是同一份內容。檔案集合、狀態、改名來源相同，而且每個檔：
 * 兩邊都有 patch 時 normalizePatch 的結果相同；沒有 patch（圖、太大）時 blob 相同。沒有任何檔時比不出來，回傳 false。
 * dev 改到相鄰行時前後文不同，這時回傳 false（要求重審），可以接受。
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
// 合併目標

/**
 * 從合併指令取出要查的 PR：{ selector, repo } 或 { problem }。
 * selector 是編號、網址或分支；沒有編號時是 null，查詢不帶 -R，讓 gh 用目前分支找。
 * 同一個指令前面用 N=5 指定過的變數算得出來（vars 取自 findOperations），其餘變數、命令替換、萬用字元、-R 沒有編號時回傳 problem，呼叫端擋下並要求寫 PR 編號。
 */
export function resolveTarget(text, vars = new Map()) {
  const parsed = parseMergeTarget(text);
  const { repo } = parsed;
  let { selector } = parsed;
  // 同一個指令前面用 N=5 指定過、值算得出來而且是數字的變數，換成它的值（findOperations 追蹤變數；迴圈變數與命令替換的值算不出來）
  const ref = selector?.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/);
  const known = ref ? vars.get(ref[1]) : null;
  if (known && known.unknownAt < 0 && /^\d+$/.test(known.text)) selector = known.text;
  if (selector === null) return repo ? { problem: '指令有 -R 但沒有 PR 編號，gh 也不接受這種寫法' } : { selector: null, repo: null };
  if (/[$`*?[\]{}~]|^-/.test(selector)) return { problem: `PR 編號寫成 ${selector}，程式無法得知它是哪一張 PR` };
  const url = selector.match(/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+/);
  return { selector, repo: url ? url[1] : repo && !/[$`{}]/.test(repo) ? repo : null };
}

// ---------------------------------------------------------------------------
// GitHub 查詢（正式用）

/** 連線失敗、逾時與 GitHub 暫時故障的訊息。只有這些與逾時、時間總額用完才放行。 */
const UNAVAILABLE = /error connecting|dial tcp|no such host|Could not resolve host|connection (?:refused|reset|timed out)|timed? ?out|\bTLS\b|\bEOF\b|network is unreachable|temporary failure|HTTP 5\d\d|API rate limit/i;
const COMMIT_MISSING = /HTTP (?:404|422)|Not Found|No common ancestor|No commit found/i;

function ghCall(args, { cwd, env = process.env }) {
  const fixed = Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) > 0 ? Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) : DEFAULT_GH_TIMEOUT_MS;
  return runGh(args, { cwd, env, timeoutMs: fixed });
}

/** 把 spawnSync 的失敗分成：丟 GithubUnavailable（逾時、連線失敗），或回傳錯誤文字讓呼叫端決定。 */
function failureText(r) {
  if (r.error) throw new GithubUnavailable(`gh 失敗：${r.error.code ?? 'error'}`);
  const text = `${r.stderr ?? ''}${r.stdout ?? ''}`.slice(0, 300);
  if (UNAVAILABLE.test(text)) throw new GithubUnavailable('連線失敗或 GitHub 暫時無法使用');
  return text.trim();
}

/** 正式用的 PR 查詢。連線失敗與逾時丟 GithubUnavailable，找不到與其他失敗丟 ReviewTargetError。已合併的 PR（試跑）用合併前的 base 當比對基準。 */
export function ghFetchPr({ selector, repo = null, cwd, env = process.env } = {}) {
  const isUrl = /^https?:\/\//.test(selector ?? '');
  const args = ['pr', 'view', ...(selector ? [selector] : []), ...(selector && repo && !isUrl ? ['-R', repo] : []), '--json', 'number,state,baseRefName,headRefOid,labels,comments,mergeCommit'];
  const r = ghCall(args, { cwd, env });
  if (r.error || r.status !== 0) {
    const text = failureText(r);
    throw new ReviewTargetError(`gh pr view 失敗：${text.slice(0, 120)}`);
  }
  let v;
  try {
    v = JSON.parse(r.stdout);
  } catch {
    throw new GithubUnavailable('gh 輸出不是 JSON');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v) || !v.headRefOid || !v.baseRefName) throw new GithubUnavailable('gh pr view 的輸出不是預期的格式');
  const slug = repo ?? '{owner}/{repo}';
  let compareBase = v.baseRefName;
  if (v.state === 'MERGED' && v.mergeCommit?.oid) {
    const c = ghCall(['api', `repos/${slug}/commits/${v.mergeCommit.oid}`], { cwd, env });
    if (!c.error && c.status === 0) {
      try {
        compareBase = JSON.parse(c.stdout)?.parents?.[0]?.sha ?? compareBase;
      } catch {
        // 讀不到就用分支名稱
      }
    }
  }
  return { number: v.number, state: v.state, base: v.baseRefName, compareBase, repo: slug, headSha: String(v.headRefOid).toLowerCase(), labels: (v.labels ?? []).map((l) => l.name), comments: v.comments ?? [] };
}

/**
 * 正式用的內容查詢：commit 相對 base 的 compare（三點比較，只含這個 commit 一側的變更）。
 * compare 的 files 最多 300 個，全在第 1 頁（第 2 頁是空的），所以只查一次；達 300 個時不知道有沒有被截斷，ok 是 false。
 * 回傳 { ok: true, files } 或 { ok: false, reason }。找不到 commit（404、422）或其他失敗時 ok 是 false，呼叫端因此要求重審。
 * 連線失敗與逾時丟 GithubUnavailable。
 */
export function ghFetchOwnContent({ repo = '{owner}/{repo}', base, commit, cwd, env = process.env } = {}) {
  const r = ghCall(['api', `repos/${repo}/compare/${base}...${commit}`], { cwd, env });
  if (r.error || r.status !== 0) {
    const text = failureText(r);
    return { ok: false, reason: COMMIT_MISSING.test(text) ? 'not-found' : 'error' };
  }
  let json;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    throw new GithubUnavailable('gh 輸出不是 JSON');
  }
  const files = Array.isArray(json?.files) ? json.files : [];
  if (files.length >= COMPARE_FILE_LIMIT) return { ok: false, reason: 'too-many-files' };
  return { ok: true, files };
}

// ---------------------------------------------------------------------------
// 判斷

const short = (sha) => String(sha).slice(0, 12);

function howToFix(pr) {
  return [
    '補法，二選一：',
    `1. CI 自動審查：執行 \`gh pr edit ${pr.number} --add-label ${REVIEW_LABEL}\`。標籤已經在時，必須先 \`gh pr edit ${pr.number} --remove-label ${REVIEW_LABEL}\` 再加，否則不會重審。PR 有合併衝突時加標籤不會觸發審查，解完衝突再加。審查約需幾分鐘，完成後 PR 會有審查留言，頁尾「審查的 commit」寫目前的 head。沒有金鑰、額度用完（留言寫「這次沒有審查」）或有 skip-ai-review 標籤時 CI 不會審，改用第 2 項。`,
    `2. 主控審查：派沒有參與實作的審查者，在 PR 留言，開頭固定是「${MASTER_MARK}」，內文有下面兩行（行首，不加引用符號）：`,
    `   審查的 commit：${short(pr.headSha)}`,
    '   結論：可以合併（或「結論：通過」，後面只能接行尾，或標點加說明）',
    '只併入最新的 dev、沒有改到這張 PR 自己的內容時，不必重審。審查之後有其他改動，必須重審。',
    '使用者在提示寫 `[skip-flow]` 時，得放行這一次合併。',
  ];
}

function violation(reason, pr, lines) {
  return { violation: true, reason, message: [`合併被擋下：PR #${pr.number} 沒有獨立審查的紀錄，或審查的不是目前的內容。`, ...lines, ...howToFix(pr)].join('\n') };
}

function targetViolation(why) {
  return {
    violation: true,
    reason: 'review-target-unknown',
    message: [`合併被擋下：程式查不到這個合併指令要合併哪一張 PR，無法確認它有獨立審查的紀錄。${why}`, '補法：把 PR 編號寫在指令裡，例如 `gh pr merge 123 --merge`，不用變數、命令替換或萬用字元；沒有編號時，目前分支必須有對應的 PR。', '使用者在提示寫 `[skip-flow]` 時，得放行這一次合併。'].join('\n'),
  };
}

/** 判斷一張 PR。回傳 { violation, reason, message? }。 */
export async function judgeReview(pr, fetchOwnContent, opts) {
  if (!ALLOWED_BASES.includes(pr.base)) return { violation: false, reason: 'base-not-dev' };
  const head = String(pr.headSha).toLowerCase();
  const evidence = reviewEvidence(pr.comments);
  const current = stateOf(evidence, head);
  if (current.state === 'pass') return { violation: false, reason: `review-ok-${current.source}` };
  if (current.state === 'revoked') return violation('review-revoked', pr, [`目前的 head ${short(head)} 有主控較晚的否定結論（結論不是「可以合併」或「通過」），撤銷了先前的通過。修正後必須對新的 commit 重審。`]);
  if (evidence.length === 0) return violation('review-missing', pr, [`目前的 head 是 ${short(head)}，PR 上找不到 CI 的審查留言，也沒有主控的「${MASTER_MARK}」留言。`]);

  // 審查的不是目前的 head。只有 PR 自己的內容沒變（只併入最新的 dev）時，舊的審查才繼續算。被否定的 commit 不能沿用。
  const commits = [...new Set(evidence.map((e) => e.commit).reverse())];
  const candidates = commits.filter((c) => stateOf(evidence, c).state === 'pass').slice(0, MAX_CANDIDATES);
  if (candidates.length === 0) return violation('review-revoked', pr, ['PR 上審查過的 commit，主控的結論都不是「可以合併」或「通過」（否定結論），所以沒有可以沿用的審查。']);
  const now = await fetchOwnContent({ ...opts, repo: pr.repo, base: pr.compareBase ?? pr.base, commit: head });
  let compared = 0;
  if (now.ok) {
    for (const c of candidates) {
      const then = await fetchOwnContent({ ...opts, repo: pr.repo, base: pr.compareBase ?? pr.base, commit: c });
      if (!then.ok) continue;
      compared += 1;
      if (sameOwnContent(now.files, then.files)) return { violation: false, reason: 'review-ok-base-merge' };
    }
  }
  const seen = candidates.map((c) => `${short(c)}（${stateOf(evidence, c).source === 'ci' ? 'CI' : '主控'}）`).join('、');
  const lines = [`目前的 head 是 ${short(head)}，審查過的 commit 是 ${seen}。`];
  if (compared === 0) {
    lines.push('比對不出 PR 相對 base 的內容有沒有改（查不到審查過的 commit、改動的檔達 300 個，或沒有檔），所以要求重審。');
    return violation('review-stale-uncomparable', pr, lines);
  }
  lines.push('審查之後，PR 自己的內容有改動（含前後文），舊的審查不算。');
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
        const target = resolveTarget(op.text, op.vars);
        if (target.problem) return targetViolation(target.problem);
        const opts = { cwd: op.cwd };
        let pr;
        try {
          pr = await fetchPr({ selector: target.selector, repo: target.repo, ...opts });
        } catch (e) {
          if (e instanceof ReviewTargetError) return targetViolation(`gh 回報：${String(e.message).slice(0, 120)}`);
          throw e;
        }
        const v = await judgeReview(pr, fetchOwnContent, opts);
        if (v.violation) return v;
        last = v;
      }
      return last;
    },
  };
}

export default createReviewCheck();
