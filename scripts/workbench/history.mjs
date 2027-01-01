// 上一次算出來的結果：判斷「壞了」（以前通過、現在沒過）與「今天多了幾件、退回幾件」。由產生器自己寫，人不改。純函式。
// 第一次算的時候沒有上一次，就用最近幾天示範站每天最後一次更新的實際結果回頭算（facts.mjs 的 seedHistory）。
// 只看比這份快照更早的紀錄，所以同一份快照算幾次結果都一樣。

const dayOf = (iso) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date(iso));
const KEEP = 60;
const RUNS = 500;

export const emptyHistory = () => ({ version: 1, passed: {}, days: {}, runs: [] });

/** 這份快照能用的部分：以前通過過的例子，與今天以前每一天最後的狀態（舊的在前）。 */
export function readHistory(history, takenAt) {
  const h = history || emptyHistory();
  const today = dayOf(takenAt);
  return {
    today, passed: Object.fromEntries(Object.entries(h.passed).filter(([, p]) => p.at < takenAt)),
    days: Object.keys(h.days).filter((d) => d < today).sort().map((day) => ({ day, at: h.days[day].at, states: h.days[day].states, defs: h.days[day].defs || {}, why: h.days[day].why || {} })),
  };
}

/** leaks 是漏接各類的件數，每次產生記一筆，看得出有沒有越來越少。 */
export function writeHistory(history, takenAt, capabilities, leaks = null, whyOf = null) {
  const h = structuredClone(history || emptyHistory());
  const states = {};
  const defs = {};
  for (const c of capabilities) {
    states[c.id] = c.stage;
    if (c.def) defs[c.id] = c.def;
    for (const e of c.examples) {
      const key = `${c.id}/${e.id}`;
      const old = h.passed[key];
      if (e.result === 'pass' && (!old || old.rev < e.rev || (old.rev === e.rev && takenAt < old.at))) h.passed[key] = { rev: e.rev, at: takenAt };
    }
  }
  const today = dayOf(takenAt);
  // 今天從做得到退回的事，記下當時的原因；之後標準再改，還查得到那一次是為什麼
  const before = Object.keys(h.days).filter((d) => d < today).sort().at(-1);
  const why = { ...(h.days[today]?.why || {}) };
  if (whyOf && before) for (const c of capabilities) if (h.days[before].states[c.id] === 'can' && c.stage !== 'can' && whyOf(c)) why[c.id] = whyOf(c);
  if (!h.days[today] || h.days[today].at <= takenAt) h.days[today] = { at: takenAt, states, defs, ...(Object.keys(why).length ? { why } : {}) };
  for (const d of Object.keys(h.days).sort().slice(0, -KEEP)) delete h.days[d];
  if (leaks) h.runs = [...(h.runs || []).filter((r) => r.at !== takenAt), { at: takenAt, leaks }].sort((a, b) => a.at.localeCompare(b.at)).slice(-RUNS);
  return h;
}

const AHEAD = ['todo', 'half', 'walk', 'can'];

/** 一件事從 from 變成 to 算什麼：gained 變成做得到、lost 不再是做得到或壞了、closer 往前一步；沒變或不重要的回 null。 */
export function moveOf(from, to) {
  if (!from || from === to) return null;
  if (to === 'can') return 'gained';
  if (from === 'can' || to === 'broken') return 'lost';
  return AHEAD.indexOf(to) > AHEAD.indexOf(from) ? 'closer' : null;
}

/**
 * 最近七天：gained 是和 since 那一天比真的多出來的，lost 是這幾天做得到過、現在不是（或現在壞了）的，events 是每一天的變化（新的在前）。
 * 壞了又修好的，在 events 裡寫 back，不重複算成多了。沒有以前的紀錄就是 null。清單新加的事不算。
 */
export function week(history, capabilities, span = 7) {
  const from = new Date(Date.parse(history.today) - span * 86400e3).toISOString().slice(0, 10);
  const old = history.days.filter((d) => d.day < from).at(-1);
  const past = [...(old ? [old] : []), ...history.days.filter((d) => d.day >= from)];
  if (!past.length) return null;
  const days = [...past, { day: history.today, states: Object.fromEntries(capabilities.map((c) => [c.id, c.stage])), defs: Object.fromEntries(capabilities.map((c) => [c.id, c.def])) }];
  // 例子或檢查改過（def 不同）的那件事，從改的那天重新起算：標準變了，不是退回，也不是多了。
  const same = (d, c) => !d.defs[c.id] || !c.def || d.defs[c.id] === c.def;
  // 每件事能比的起點：從這一天起，標準一直和現在相同。這幾天標準剛改過、還沒有同一套標準的舊紀錄的，沒有起點。
  const baseOf = (c) => { let at = -1; for (let i = past.length - 1; i >= 0 && same(past[i], c); i -= 1) at = i; return at; };
  const base = new Map(capabilities.map((c) => [c.id, baseOf(c)]));
  const could = new Set(capabilities.filter((c) => base.get(c.id) >= 0 && past[base.get(c.id)].states[c.id] === 'can').map((c) => c.id));
  const events = [];
  for (let i = 1; i < days.length; i += 1) for (const c of capabilities) {
    const [was, now] = [days[i - 1].states[c.id], days[i].states[c.id]];
    const move = now && same(days[i - 1], c) ? moveOf(was, now) : null;
    if (move) events.push({ day: days[i].day, id: c.id, move: move === 'gained' && could.has(c.id) ? 'back' : move, from: was, to: now });
    if (now === 'can' && same(days[i], c)) could.add(c.id);
  }
  const started = (c) => past[base.get(c.id)]?.states[c.id];
  return {
    // 標準在這段期間改過的事：不和以前比，另外說有幾件，才不會看起來像什麼都沒變
    reset: capabilities.filter((c) => past.some((d) => !same(d, c))).map((c) => c.id),
    // 沒有可比資料的事，與其餘每件事從哪一天起可以比。頁面用這兩個決定寫「幾件」還是「沒有可比資料」
    blind: capabilities.filter((c) => base.get(c.id) < 0).map((c) => c.id),
    starts: Object.fromEntries(capabilities.filter((c) => base.get(c.id) >= 0).map((c) => [c.id, past[base.get(c.id)].day])),
    since: past[0].day, events: events.reverse(),
    gained: capabilities.filter((c) => c.stage === 'can' && started(c) && started(c) !== 'can').map((c) => c.id),
    lost: capabilities.filter((c) => c.stage === 'broken' || (could.has(c.id) && c.stage !== 'can')).map((c) => c.id),
  };
}

/**
 * 留著的紀錄裡，最近一次有事情從做得到退回：哪一件、哪一天、變成什麼。標準改過的那一天也算，另外標明（same 是 false）：那不一定是東西壞了。
 * why 是當時記下的原因；以前的紀錄沒有記原因，就是 null。
 */
export function lastLost(history, capabilities, ids = null) {
  const days = [...history.days, { day: history.today, states: Object.fromEntries(capabilities.map((c) => [c.id, c.stage])), defs: Object.fromEntries(capabilities.map((c) => [c.id, c.def])), why: {} }];
  for (let i = days.length - 1; i > 0; i -= 1) {
    const hit = capabilities.filter((c) => (!ids || ids.has(c.id)) && days[i - 1].states[c.id] === 'can' && days[i].states[c.id] && days[i].states[c.id] !== 'can');
    if (hit.length) return hit.map((c) => ({ id: c.id, day: days[i].day, to: days[i].states[c.id], same: !days[i - 1].defs?.[c.id] || !days[i].defs?.[c.id] || days[i - 1].defs[c.id] === days[i].defs[c.id], why: days[i].why?.[c.id] ?? null }));
  }
  return [];
}

/** 壞了的事：以前做得到、現在壞了或有新發現的錯。days 是到今天第幾天，late 是超過期限。只差重走一次的不算壞。 */
export function badOf(recent, capabilities, today, limit, days = []) {
  // 壞掉那天清單的標準剛好也改過時，那一天不拿來和前一天比，所以查不到是哪天退回的；這時從連續壞了的第一天起算。
  const brokenSince = (id) => { let first = null; for (const d of [...days].reverse()) { if (d.states[id] !== 'broken') break; first = d.day; } return first; };
  return capabilities.filter((c) => c.stage === 'broken' || (recent?.lost.includes(c.id) && ['half', 'todo'].includes(c.stage))).map((c) => {
    const since = recent?.events.find((e) => e.id === c.id && e.move === 'lost')?.day ?? (c.stage === 'broken' ? brokenSince(c.id) : null) ?? today;
    const days = Math.round((Date.parse(today) - Date.parse(since)) / 86400e3);
    return { id: c.id, since, days, late: days > limit };
  }).sort((a, b) => b.days - a.days);
}
