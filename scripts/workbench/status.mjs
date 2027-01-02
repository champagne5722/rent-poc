// 狀態怎麼算，全部只在這一個檔；頁面、圖與漏接檢查只讀它的結果。沒有任何地方可以用人手填狀態。
// 順序：一筆證據的結果 → 一個例子的結果 → 一件事的狀態 → 一步、一個功能的狀態。
//
// 證據的種類（功能清單的 evidence[].type）：
//   demo_run    示範站每次更新後，程式自動從畫面走一遍的某一項（只認現在這一版）
//   demo_walk   手動啟動的示範站走查的某一個例子（或舊的步驟；示範站換版、而且這件事盯著的檔案有改，就要重走）
//   auto_test、data_check  示範站這一版的自動檢查
//   law_check、human_walk、ceo_check  人做的紀錄。紀錄的格式還沒核准，現在一律讀不到，所以不會是通過
// 證據的結果：pass 通過、fail 失敗、skipped 外部原因略過、unverified 這次沒驗、stale 過期、missing 清單寫了但找不到這個名字、weak 證明不了這件事、none 沒有紀錄。
// 例子有沒有被完整驗到，看清單替例子寫的 coverage：complete 是必要的檢查合起來驗到整個例子，incomplete 是沒有（uncovered 寫缺什麼）。
// 有些例子要兩三個檢查合起來才驗得完，所以不逐筆看。清單沒寫 coverage 的舊資料才看每筆檢查的 covers（partial 是只驗到一部分），兩個都沒寫當成驗到全部。

// 算法的五種狀態（給主控的 JSON 用這一組）。
export const STATE = { broken: '壞了', can: '做得到', part: '做一部分', unsure: '待確認', cannot: '還不能' };
// 看板上顯示的五種。由上面的狀態與「還差什麼」決定，差別只在一件事：每一條都做好了、只差有人從示範站的畫面走過的，
// 單獨成一類，才不會和真的還沒做的混在一起。
export const STAGE = { broken: '壞了', can: '做得到', walk: '做好了，差走一次', half: '做一部分', todo: '還沒做' };
export const ORDER = ['broken', 'can', 'walk', 'half', 'todo'];

const MANUAL = { law_check: '法規核對', human_walk: '獨立走查', ceo_check: '抽查' };
const RUN = { 通過: 'pass', 失敗: 'fail', 略過: 'skipped', 未執行: 'unverified', 這次沒驗: 'unverified' };
const WALK = { 通過: 'pass', 失敗: 'fail', 只做到一部分: 'partial' };

/** 手動做的證據過期沒有：版本相同就沒過期；版本不同時，這件事盯著的檔案都沒改才算沒過期。沒寫盯哪裡就採最嚴。 */
export function isStale(sha, watch, facts) {
  if (sha === facts.live) return false;
  const changed = facts.changedSince?.[sha];
  return !changed || !watch?.length || changed.some((f) => watch.some((w) => f.startsWith(w)));
}

/** 一筆證據。facts：live、acceptance、walk、evidence（讀不到是 null）、changedSince、records。 */
export function checkEvidence(ev, cap, example, facts) {
  const got = evidenceResult(ev, cap, example, facts);
  return got.result === 'pass' && ev.covers === 'partial' ? { ...got, result: 'partial', gap: ev.missing || null } : got;
}

function evidenceResult(ev, cap, example, facts) {
  const { type, check } = ev;
  // 例子的文字改過（版次加一）而檢查沒有重新對過，舊的檢查不算。清單替每筆檢查寫它是對哪一版例子驗的（for_rev，舊寫法是 rev），沒寫就是第 1 版；
  // 清單另外寫 counts 是 false 的（對的是舊版，或查過不算數），也不算。
  if (((ev.rev ?? ev.for_rev ?? 1) !== example.rev || ev.counts === false) && !(type in MANUAL)) return { type, check, result: 'none', at: null };
  // 名字對得上、但證明不了這件事的檢查（例如走的是別人的帳號）。只會少算，不會多算。
  const weak = facts.weak?.find((w) => w.check === check && w.capability === cap.id);
  if (weak) return { type, check, result: 'weak', why: weak.why, at: null };
  if (type === 'demo_run') {
    const run = facts.acceptance;
    if (!run || run.sha !== facts.live) return { type, check, result: 'unverified', at: null };
    const item = run.items.find((i) => i.name === check);
    return { type, check, result: item ? RUN[item.result] ?? 'unverified' : 'missing', at: run.at };
  }
  if (type === 'demo_walk') {
    const { walk } = facts;
    if (!walk) return { type, check, result: 'unverified', at: null };
    const tail = check.split(' › ').at(-1);
    const id = tail.match(/^例子\s+(F\d+-C\d+-E\d+)$/)?.[1];
    if (id && !walk.examples?.length) return { type, check, result: 'unverified', at: null };
    // 清單寫「檔案 › 例子 F01-C04-E01」讀例子對照表；舊寫法「檔案 › 步驟」照舊讀步驟
    const hit = id ? walk.examples.find((x) => x.id === id) : (walk.steps || []).find((s) => s.name === tail);
    const result = hit ? WALK[hit.result] ?? 'unverified' : 'missing';
    return {
      type, check,
      result: result === 'pass' && isStale(walk.sha, cap.watch, facts) ? 'stale' : result,
      ...(result === 'partial' ? { incomplete: true, gap: hit.reason || null } : {}),
      at: walk.at,
    };
  }
  if (type === 'auto_test' || type === 'data_check') {
    if (!facts.evidence) return { type, check, result: 'unverified', at: null };
    return { type, check, result: facts.evidence.tests[check] === 'found' ? 'pass' : 'missing', at: facts.liveAt ?? null };
  }
  if (!(type in MANUAL)) throw new Error(`${cap.id} 寫了不認得的證據種類：${type}`);
  // 寫的人不能驗自己的；例子改過版次，舊紀錄不算。
  const rec = (facts.records || []).filter((r) => r.type === type && r.capability === cap.id && r.example === example.id && r.rev === example.rev && r.by && r.by !== r.author).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (!rec) return { type, check, result: 'none', at: null };
  return { type, check, result: !rec.passed ? 'fail' : isStale(rec.sha, cap.watch, facts) ? 'stale' : 'pass', at: rec.at };
}

/** 沒拆例子的事：整句當成一個例子算。 */
export const examplesOf = (cap) => (cap.examples?.length ? cap.examples : [{ id: 'E00', rev: 1, kind: cap.kind || 'screen', text: cap.can, must: true, source: 'spec', evidence: cap.evidence || [], whole: true }]);

export const isAuto = (t) => t === 'auto_test' || t === 'data_check';
/** 有畫面的事只靠測試不算數：測試自己標成必要也不行。 */
const requiredOf = (example) => {
  const marked = (example.evidence || []).filter((e) => e.required);
  const need = marked.length ? marked : example.evidence || [];
  return example.kind === 'screen' ? need.filter((e) => !isAuto(e.type)) : need;
};

/**
 * 一個例子。result：undecided 還沒定、fail 沒過、pass 通過、stale 待重驗、unverified 這次沒驗、partial 檢查過了但只驗到一部分、built 後面做好了但畫面還沒確認、lost 檢查不見了、none 沒有證據。
 * regressed：這一版次以前通過、現在沒過。flawed：通過了，但有開著的錯誤指到它。
 */
export function exampleResult(example, cap, facts, bugs = []) {
  const all = (example.evidence || []).map((ev) => ({ ...checkEvidence(ev, cap, example, facts), required: requiredOf(example).includes(ev) }));
  const need = all.filter((e) => e.required);
  const has = (r) => need.some((e) => e.result === r);
  const auto = all.filter((e) => isAuto(e.type));
  // 檢查本身過了（不管它驗到多少）；整個例子驗完了沒
  const okay = (e) => e.result === 'pass' || e.result === 'partial';
  const covered = !need.some((e) => e.incomplete) && (example.coverage ? example.coverage === 'complete' : !has('partial'));
  let result = 'none';
  if (example.source === 'undecided') result = 'undecided';
  else if (has('fail')) result = 'fail';
  else if (need.length && need.every(okay)) result = covered ? 'pass' : 'partial';
  else if (has('stale')) result = 'stale';
  else if (has('skipped') || has('unverified')) result = 'unverified';
  else if (has('partial')) result = 'partial';
  else if (example.kind === 'screen' && auto.length && auto.every((e) => e.result === 'pass')) result = 'built';
  else if (example.kind === 'screen' && auto.length && auto.every(okay)) result = 'partial';
  else if (example.kind === 'screen' && auto.length && auto.every((e) => e.result === 'unverified')) result = 'unverified';
  else if (all.some((e) => e.result === 'missing')) result = 'lost';
  const walkGap = all.filter((e) => e.incomplete && e.gap).map((e) => e.gap).join('；');
  const before = facts.history?.passed?.[`${cap.id}/${example.id}`];
  return {
    id: example.id, rev: example.rev, kind: example.kind, text: example.text, must: example.must !== false, whole: Boolean(example.whole), result, evidence: all,
    gap: result === 'partial' ? walkGap || example.uncovered || all.map((e) => e.gap).filter(Boolean).join('；') || null : null,
    regressed: result === 'fail' && before?.rev === example.rev,
    flawed: result === 'pass' && bugs.some((b) => b.examples.includes(example.id)),
  };
}

/** 一件事。由上往下，第一個成立的就是。bugs：指到這件事、而且還開著的錯誤票。 */
export function capabilityStatus(cap, facts) {
  const bugs = facts.bugsOf?.(cap) ?? [];
  const examples = examplesOf(cap).map((e) => exampleResult(e, cap, facts, bugs));
  const must = examples.filter((e) => e.must);
  const some = (...r) => must.some((e) => r.includes(e.result));
  let state = 'cannot';
  if (must.some((e) => e.regressed)) state = 'broken';
  else if (must.length && must.every((e) => e.result === 'pass')) state = bugs.length ? 'part' : 'can';
  else if (some('pass')) state = 'part';
  else if (some('stale', 'unverified', 'partial')) state = 'unsure';
  return { state, stage: stageOf(state, must, bugs, cap.has_screen !== false), examples, bugs };
}

/** 只差走一次：沒通過的每一條都是做好了但還沒從畫面走過、要重走，或這次沒驗到，而且沒有已知的錯。 */
function stageOf(state, must, bugs, hasScreen) {
  if (state === 'broken') return state;
  // 大數字只算有人或程式從示範站的畫面走過的。每一條都是規則、只有自動檢查的，也要走過一次才算
  if (state === 'can') return !hasScreen || must.some((e) => e.evidence.some((v) => ['demo_run', 'demo_walk'].includes(v.type) && v.result === 'pass')) ? 'can' : 'walk';
  const left = must.filter((e) => e.result !== 'pass');
  if (!bugs.length && left.length && left.every((e) => ['built', 'stale', 'unverified'].includes(e.result))) return 'walk';
  return must.some((e) => !['none', 'lost', 'undecided'].includes(e.result)) ? 'half' : 'todo';
}

/** 幾件事合起來（一步、一個功能、圖上一塊）：用同一組詞。 */
export function combine(stages) {
  if (!stages.length) return 'todo';
  if (stages.includes('broken')) return 'broken';
  return ['can', 'todo'].find((s) => stages.every((x) => x === s)) ?? (stages.every((s) => s === 'can' || s === 'walk') ? 'walk' : 'half');
}

/** 例子分幾種數：固定案例與頁面共用。 */
export function tallyExamples(examples) {
  const n = { pass: 0, flawed: 0, undecided: 0, recheck: 0, failed: 0, notYet: 0 };
  for (const e of examples) {
    const key = e.flawed ? 'flawed' : { pass: 'pass', undecided: 'undecided', stale: 'recheck', unverified: 'recheck', partial: 'recheck', fail: 'failed' }[e.result] ?? 'notYet';
    n[key] += 1;
  }
  return n;
}

const KIND = new Set(['screen', 'calc', 'guard', 'legal', 'clarity']);
const FORBIDDEN = /^(?:status|states?|pass(?:es|ed)?|done|progress|complete[d]?|finished|result|legacyProgress|狀態|進度|完成)$/i;

/** 功能清單不准出現任何狀態欄位，寫錯的也不准：出現就整份拒絕，不猜。 */
export function assertList(list) {
  const walk = (node, at) => {
    if (Array.isArray(node)) { node.forEach((x, i) => walk(x, `${at}[${node[i]?.id ?? i}]`)); return; }
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN.test(k)) throw new Error(`功能清單的 ${at} 有「${k}」欄位。狀態只能由程式從檢查的結果算，不能寫在清單裡`);
      walk(v, `${at}.${k}`);
    }
  };
  walk(list, '清單');
  const ids = new Set();
  for (const f of list.features) for (const c of f.capabilities) {
    if (ids.has(c.id)) throw new Error(`功能清單有兩個 ${c.id}`);
    ids.add(c.id);
    const seen = new Set();
    for (const e of c.examples || []) {
      if (seen.has(e.id) || !KIND.has(e.kind) || !Number.isInteger(e.rev)) throw new Error(`${c.id} 的例子 ${e.id} 編號重複、類型不認得，或沒有版次`);
      seen.add(e.id);
    }
  }
  return list;
}
