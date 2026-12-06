// S2-06（#682，規格 #658）：決策紀錄（ADR）變更後的擴散清單。
// 這個檔是純函式，不連 GitHub：哪些 ADR 被改、哪些票引用它、PR 本文的擴散清單有沒有逐項處理。
// 不依賴 Claude Code。查詢 GitHub 的部分在 adr-spread-checks.mjs。

/** 擴散清單的標題。 */
export const SPREAD_HEADING = '擴散清單';

const ADR_PATH = /^docs\/adr\/(\d{4})-[^/]*\.md$/;

/**
 * 從 PR 的檔案清單取出被改到的 ADR 編號（四位數字串）。
 * files：[{ path, status, previous_filename? }]。新增的 ADR（status 是 added）還沒有人引用，不算。
 * status 沒寫時當成修改。
 */
export function changedAdrIds(files) {
  const ids = new Set();
  for (const f of Array.isArray(files) ? files : []) {
    const m = String(f?.path ?? f?.filename ?? '').match(ADR_PATH);
    if (m && f.status !== 'added') ids.add(m[1]);
    const prev = String(f?.previous_filename ?? '').match(ADR_PATH);
    if (prev) ids.add(prev[1]);
  }
  return [...ids].sort();
}

const SPEC_TITLE = /^\s*\[?\s*(?:Spec|規格)/i;

/** 本文有沒有引用這份 ADR（ADR-9、ADR-0009、ADR 0009 都算，ADR-0100 不算 ADR-0010）。 */
export function mentionsAdr(text, id) {
  return new RegExp(`\\bADR[-\\s]?0*${Number(id)}(?!\\d)`, 'i').test(String(text ?? ''));
}

/**
 * 引用這份 ADR 的規格與票。依據是 S2-05 的那一行與本文裡的編號，所以整份本文都掃。
 * issues：[{ number, title, state, body }]，state 是 OPEN 或 CLOSED（不分大小寫）。
 * 開著的票全算。已關的票只算規格（標題以 Spec 或「規格」開頭）。
 */
export function referencingIssues(issues, id) {
  return (Array.isArray(issues) ? issues : [])
    .filter((i) => mentionsAdr(i?.body, id) || mentionsAdr(i?.title, id))
    .filter((i) => String(i.state).toUpperCase() === 'OPEN' || SPEC_TITLE.test(String(i.title ?? '')))
    .map((i) => ({ number: Number(i.number), title: String(i.title ?? ''), state: String(i.state).toUpperCase() }))
    .sort((a, b) => a.number - b.number);
}

/** PR 本文的擴散清單段落：標題含「擴散清單」，內容到下一個標題為止。沒有時回傳 null。 */
export function spreadSection(body) {
  const lines = String(body ?? '').split('\n');
  const start = lines.findIndex((l) => /^\s*#{1,6}\s*(?:\*\*)?\s*擴散清單/.test(l));
  if (start < 0) return null;
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*#{1,6}\s/.test(l)) break;
    out.push(l);
  }
  return out.join('\n');
}

const DONE = /已改/;
const UNAFFECTED = /不受影響([\s\S]*)$/;

/**
 * 判斷擴散清單。required：[{ number }]，必須逐項列出。
 * 回傳 { ok, reason, problems: [{ number, problem }] }。
 * reason：no-spread-list（沒有擴散清單段落）、item-missing（有項目沒列）、item-no-result（沒有處理結果）、
 * unaffected-no-reason（寫不受影響但沒有理由）、spread-ok。
 * 每一項的處理結果看那一項所在的那一行：「已改」，或「不受影響」加理由（至少 2 個字）。
 */
export function checkSpreadList(body, required) {
  const section = spreadSection(body);
  if (section === null) return { ok: false, reason: 'no-spread-list', problems: [] };
  const lines = section.split('\n');
  const problems = [];
  for (const { number } of required) {
    const re = new RegExp(`(?:^|[^A-Za-z0-9])#${number}(?!\\d)`);
    const line = lines.find((l) => re.test(l));
    if (line === undefined) {
      problems.push({ number, problem: 'item-missing' });
      continue;
    }
    if (DONE.test(line)) continue;
    const m = line.match(UNAFFECTED);
    if (!m) problems.push({ number, problem: 'item-no-result' });
    else if (m[1].replace(/[\s:：，,;；\-–—*_`。.（）()]/g, '').length < 2) problems.push({ number, problem: 'unaffected-no-reason' });
  }
  if (problems.length === 0) return { ok: true, reason: 'spread-ok', problems };
  const order = ['item-missing', 'item-no-result', 'unaffected-no-reason'];
  const reason = order.find((r) => problems.some((p) => p.problem === r));
  return { ok: false, reason, problems };
}

/** 擴散清單的範本，貼進 PR 本文後逐項填處理結果。處理結果先寫「待填」，沒填完檢查不會放行。 */
export function spreadTemplate(rows) {
  const lines = [`## ${SPREAD_HEADING}`, ''];
  if (rows.length === 0) lines.push('沒有引用這份決策紀錄的規格與開著的票。');
  for (const r of rows) lines.push(`- #${r.number} ${r.title}（${r.state === 'OPEN' ? '開著' : '已關的規格'}）：待填（已改，或「不受影響：理由」）`);
  return lines.join('\n');
}
