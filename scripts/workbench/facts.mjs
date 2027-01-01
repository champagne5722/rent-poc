// 票、功能、使用者做得到的事三者的對應。看板與漏接檢查共用這一份，兩邊的說法不會不同。純函式。
import { createHash } from 'node:crypto';
import { INTERNAL_LABEL } from './config.mjs';
import { emptyHistory, readHistory, writeHistory } from './history.mjs';
import { assertList, capabilityStatus, combine } from './status.mjs';

/** 開著的 PR 對到哪幾張票：標題寫的票號，或本文寫「Closes #n」。 */
export function linkedIssues(pull, has) {
  const nums = [
    ...[...pull.title.matchAll(/#(\d+)/g)].map((m) => Number(m[1])),
    ...[...pull.body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi)].map((m) => Number(m[1])),
  ];
  return [...new Set(nums)].filter(has);
}

/** 票的本文寫「能力：F06-C03」或「能力：F06-C03/E08」，代表這張票是在做（或在修）那件事。 */
export function capabilityRefs(body) {
  const out = [];
  for (const [, line] of body.matchAll(/^[ \t>*-]*能力[:：]\s*(.+)$/gm)) for (const [, id, example] of line.matchAll(/(F\d{2}-C?\d+)(?:\s*[/／]\s*(E\d{2}))?/g)) out.push({ id, example: example || null });
  return out;
}

/** 文字裡提到的每一件事的編號。改動的標題與說明、它處理的票寫到哪幾件事，就當它在做那幾件。 */
export const idsIn = (text) => [...new Set([...String(text ?? '').matchAll(/F\d{2}-C?\d+/g)].map((m) => m[0]))];

/** 對照表的每一條對到哪幾件事：清單裡每件事的依據（basis）寫了它的編號。 */
export function decisionNeeds(facts) {
  const out = new Map();
  for (const c of facts.capabilities.values()) for (const b of c.basis || []) for (const [id] of String(b.ref).matchAll(/\b[SI]\d{2}\b/g)) if (!out.get(id)?.includes(c.id)) out.set(id, [...(out.get(id) || []), c.id]);
  return out;
}

/** 這件事的標準有沒有改過：例子、檢查，與判定不算數的檢查。 */
const definition = (c, weak = []) => createHash('sha1').update(JSON.stringify([c.examples, c.evidence, c.kind, c.has_screen, weak.filter((w) => w.capability === c.id)])).digest('hex').slice(0, 10);

// 看的範圍。預設只看屋主第一版（主線的需求清單）；第一版其他（別的角色、不在主線上的事）與之後的事可以切換。
export const SCOPES = { owner: '屋主第一版', others: '第一版其他', later: '之後' };
export const scopeOf = (cap) => Object.keys(SCOPES).find((k) => SCOPES[k] === cap.release) ?? null;

/**
 * 沒有歷史時，用快照裡前幾天示範站實際的結果回頭算。每一天都用現在的功能清單與算法，只換成那一天的示範站版本、走查結果與自動檢查。
 */
export function seedHistory(snapshot) {
  let history = emptyHistory();
  for (const p of snapshot.past || []) {
    const { sources: s } = snapshot;
    const then = { takenAt: p.at, history, sources: { ...s, deploys: { ...s.deploys, data: [{ sha: p.sha, at: p.at, deployed: true }] }, acceptance: { ok: true, data: p.acceptance }, evidence: { ok: true, data: p.evidence }, walk: s.walk.ok && s.walk.data.at <= p.at ? { ok: true, data: { ...s.walk.data, changedSince: p.changedSince } } : { ok: false } } };
    history = writeHistory(history, p.at, [...buildFacts(then).capabilities.values()]);
  }
  return history;
}

/** 屋主這條路：清單裡每件事寫它在哪一步（step）與順序（order），這裡只照著排。 */
export function pathOf(capabilities) {
  const steps = new Map();
  for (const c of capabilities.filter((x) => x.step && x.scope === 'owner').sort((a, b) => a.order - b.order)) steps.set(c.step, [...(steps.get(c.step) || []), c]);
  return [...steps].map(([step, list]) => ({ step, order: Math.min(...list.map((c) => c.order)), capabilities: list.map((c) => c.id) })).sort((a, b) => a.order - b.order);
}

export function buildFacts(snapshot) {
  const { sources: s } = snapshot;
  const ok = (k) => (s[k].ok ? s[k].data : null);
  const issues = ok('issues')?.issues || [];
  const pulls = ok('issues')?.pulls || [];
  const byNumber = new Map(issues.map((i) => [i.number, i]));
  // 開著的改動在做哪幾件事：清單指定的（pulls），加上它自己與它處理的票在內容裡寫到的編號。
  const pinned = new Map((s.plan.ok ? s.plan.data.list.pulls || [] : []).map((x) => [x.pull, x.capabilities]));
  const openPulls = pulls.filter((p) => p.state === 'open').map((p) => { const linked = linkedIssues(p, (n) => byNumber.has(n)); return { ...p, issues: linked, needs: [...new Set([...(pinned.get(p.number) || []), ...idsIn(`${p.title}\n${p.body}`), ...linked.flatMap((n) => idsIn(`${byNumber.get(n).title}\n${byNumber.get(n).body}`))])] }; });
  const worked = new Set(openPulls.flatMap((p) => p.needs));
  const doing = new Set(openPulls.flatMap((p) => p.issues));
  // 用快照的時間判斷開著沒有，回頭算前幾天時才對。
  const isOpen = (i) => i.createdAt <= snapshot.takenAt && (i.state === 'open' || i.closedAt > snapshot.takenAt);
  const openTickets = new Set(issues.filter(isOpen).map((i) => i.number));
  const list = s.plan.ok ? assertList(s.plan.data.list) : { features: [], engineering: { specs: [], tickets: [] } };

  // 票自己寫的「能力：」行。錯誤票開著，它指到的事最高只能是做一部分。
  const named = new Map();
  for (const i of issues) for (const r of capabilityRefs(i.body)) named.set(r.id, [...(named.get(r.id) || []), { ...r, issue: i }]);
  const linked = list.bugs || [];
  const bugsOf = (cap) => [
    ...linked.filter((b) => b.capability === cap.id && openTickets.has(b.ticket)),
    ...(named.get(cap.id) || []).filter((r) => isOpen(r.issue) && r.issue.labels.includes('bug') && !linked.some((b) => b.capability === cap.id && b.ticket === r.issue.number)).map((r) => ({ ticket: r.issue.number, examples: r.example ? [r.example] : [], text: null })),
  ];
  const deploy = (ok('deploys') || []).filter((d) => d.deployed).at(-1);
  const history = readHistory(snapshot.history, snapshot.takenAt);
  const facts = { weak: list.weakChecks, live: deploy?.sha ?? null, liveAt: deploy?.at ?? null, acceptance: ok('acceptance'), walk: ok('walk'), changedSince: ok('walk')?.changedSince, evidence: ok('evidence'), history, bugsOf };

  const capabilities = new Map();
  const mapped = new Set();
  const features = list.features.map((f) => {
    const mine = f.capabilities.filter((c) => scopeOf(c)).map((c) => {
      const tickets = [...new Set([...(c.tickets || []), ...(named.get(c.id) || []).map((r) => r.issue.number)])];
      const status = capabilityStatus(c, facts);
      // 開著的改動對到哪件事：錯誤票是正在修；這件事自己的票，或它的依據寫到的票，是正在做。
      const cited = (c.basis || []).flatMap((b) => [...String(b.ref).matchAll(/#(\d+)/g)].map((m) => Number(m[1])));
      const work = status.bugs.some((b) => doing.has(b.ticket)) ? 'fixing' : [...tickets, ...cited].some((n) => doing.has(n)) || worked.has(c.id) ? 'building' : null;
      for (const n of [...tickets, ...cited, ...status.bugs.map((b) => b.ticket)]) mapped.add(n);
      return { ...c, tickets, feature: f.id, scope: scopeOf(c), ...status, work, def: definition(c, list.weakChecks) };
    });
    for (const c of mine) capabilities.set(c.id, c);
    return { ...f, capabilities: mine };
  });
  const path = pathOf([...capabilities.values()]).map((p) => ({ ...p, state: combine(p.capabilities.map((id) => capabilities.get(id).stage)) }));

  // 一張票屬於哪個功能：功能或某件事直接寫到它，優先於它掛在哪份規格底下。
  const direct = new Map();
  for (const f of features) for (const n of [...f.capabilities.flatMap((c) => [...c.tickets, ...linked.filter((b) => b.capability === c.id).map((b) => b.ticket)]), ...f.tickets]) if (!direct.has(n)) direct.set(n, f.id);
  const engineering = new Set(list.engineering.tickets);
  const bySpec = new Map([...features.flatMap((f) => f.specs.map((n) => [n, f.id])), ...list.engineering.specs.map((n) => [n, 'engineering'])]);
  const ownerOf = (issue) => {
    if (direct.has(issue.number)) return direct.get(issue.number);
    if (engineering.has(issue.number) || issue.labels.includes(INTERNAL_LABEL)) return 'engineering';
    const seen = new Set();
    for (let at = issue; at && !seen.has(at.number); at = byNumber.get(at.parent)) {
      seen.add(at.number);
      if (bySpec.has(at.number)) return bySpec.get(at.number);
    }
    return null;
  };
  // 只用來收別的票、自己沒有工作的：地圖，與底下有子票的。
  const parents = new Set(issues.map((i) => i.parent).filter(Boolean));
  const isWork = (i) => !parents.has(i.number) && !i.labels.includes('wayfinder:map');
  // 開著、但對不到任何一件事的改動。工程內務不算。頁面要說「不知道」，不能說沒有。
  const housekeeping = new Set(list.engineering.pulls || []);
  const strayPulls = openPulls.filter((p) => !p.issues.some((n) => mapped.has(n)) && !p.needs.some((id) => capabilities.has(id)) && !housekeeping.has(p.number) && !(p.issues.length && p.issues.every((n) => ownerOf(byNumber.get(n)) === 'engineering')));
  return { strayPulls, list, issues, byNumber, openPulls, openTickets, doing, features, capabilities, path, ownerOf, isWork, live: facts.live, liveAt: facts.liveAt, acceptance: facts.acceptance, history };
}
