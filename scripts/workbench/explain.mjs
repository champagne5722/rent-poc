// 把算出來的結果翻成看板上的白話：每個例子一個詞，加上「憑什麼」。不寫檢查的原名、檔名與版本代碼，那些只給主控的 JSON。純函式。
import { isAuto } from './status.mjs';

const md = (iso) => (iso ? new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' }).format(new Date(iso)) : '');

export const RESULT = {
  pass: '通過', flawed: '有已知的錯', broken: '壞了', fail: '這次沒過', stale: '要重走', unverified: '這次沒驗', partial: '只驗到一部分', built: '還沒走過', undecided: '還沒定', lost: '檢查不見了', none: '還不能',
};
export const resultKey = (e) => (e.regressed ? 'broken' : e.flawed ? 'flawed' : e.result);

const RUN = {
  pass: (d) => `${d} 示範站更新後，程式從畫面走過一次，成功。`, fail: (d) => `${d} 示範站更新後，程式從畫面走這一步，沒有成功。`,
  skipped: () => '這一步這次因為外面的原因沒有跑，不算通過。', unverified: () => '這次讀不到自動走查的結果，不知道現在好不好。', missing: () => '自動走查裡還沒有這一步。', none: () => '說法改過了，還沒有照新的說法驗。',
};
const WALK = {
  pass: (d) => `${d} 在示範站從畫面走過一次，成功；之後相關的畫面沒有改過。`,
  partial: (d, gap) => `${d} 在示範站從畫面走過，只做到一部分${gap ? `：${gap}` : ''}。`,
  stale: (d) => `${d} 在示範站從畫面走過一次，成功。之後示範站更新過，要重走才算數。`,
  fail: (d) => `${d} 在示範站從畫面走，這一步沒有成功。`, unverified: (d) => (d ? `${d} 那次走查沒有走到這一步。` : '這次讀不到走查的紀錄。'), missing: () => '走查裡沒有這一步。', none: () => '說法改過了，還沒有照新的說法驗。',
};
const AUTO = { pass: () => '自動檢查通過。', missing: () => '原本的自動檢查不見了，可能改過名字。', unverified: () => '這次讀不到自動檢查。', none: () => '說法改過了，還沒有照新的說法驗。' };

function proofText(e) {
  const d = md(e.at);
  if (e.result === 'weak') return e.why;
  if (e.type === 'demo_run') return RUN[e.result](d);
  if (e.type === 'demo_walk') return WALK[e.result](d, e.gap);
  if (isAuto(e.type)) return AUTO[e.result]();
  if (e.type === 'law_check') return e.result === 'pass' ? `AI 在 ${d}查過條文，沒有律師看過。` : '還沒有查過條文的紀錄，也沒有律師看過。';
  return e.result === 'pass' ? `${d}有人實際試過，沒有問題。` : '還沒有人實際試過。';
}

/** 一個例子的「憑什麼」。看得到畫面的才給示範站的入口。 */
export function explain(e) {
  // 從畫面走過的寫在前面，那是最有力的憑據
  const order = (x) => (isAuto(x.type) ? 1 : 0);
  // 只驗到一部分的檢查，本身是通過的：照通過寫，整條有沒有驗完另外寫一句；走查直接判只做到一部分的不改寫成通過
  const seenAs = (x) => (x.result === 'partial' && !x.incomplete ? { ...x, result: 'pass' } : x);
  const why = [...new Set([...e.evidence].sort((a, b) => order(a) - order(b)).map(seenAs).filter((x) => x.required || x.result === (e.result === 'lost' ? 'missing' : 'pass')).map(proofText))];
  if (e.result === 'partial' && !e.evidence.some((x) => x.incomplete)) why.push(`這些檢查合起來只驗到這一條的一部分${e.gap ? `：${e.gap}` : ''}，所以不算通過。`);
  if (e.result === 'undecided') why.unshift('這一條要不要做、怎麼做，還沒有決定。');
  else if (e.result === 'built') why.push('還沒有從示範站的畫面走過，所以先不算。');
  else if (!why.length) why.push('示範站上還沒有，或沒有任何檢查能證明做得到。');
  if (e.kind === 'legal' && !why.some((w) => w.includes('律師'))) why.push('沒有律師看過。');
  const seen = e.evidence.some((x) => x.required && ['demo_run', 'demo_walk'].includes(x.type) && ['pass', 'partial', 'fail', 'stale'].includes(x.result));
  if (e.result === 'pass' && !seen) why.push('這一條是規則，沒有畫面可以看。');
  return { why, see: seen, lack: e.result === 'pass' ? '' : lackOf(e), redo: e.result === 'pass' ? '' : redoOf(e), owes: owesOf(e) };
}

// 每一條例子還欠哪一種查驗：自動檢查、法規核對、示範站走查、有人實際試過，各自標出來。不說「還沒有算數的檢查」這種要猜的話。
export const OWE = { demo_run: '示範站走查', demo_walk: '示範站走查', auto_test: '自動檢查', data_check: '自動檢查', law_check: '法規核對', human_walk: '有人實際試過', ceo_check: '有人實際試過' };
const BY_KIND = { screen: '示範站走查', calc: '自動檢查', guard: '自動檢查', legal: '法規核對', clarity: '有人實際試過' };
/** 必要的檢查裡沒過的各是哪一種；再加上這一類例子本來就要的那一種（例如有畫面的事要示範站走查、合法的事要法規核對），那一種還沒有通過的紀錄時。 */
export function owesOf(e) {
  if (e.result === 'pass' || e.result === 'undecided') return [];
  const need = e.evidence.filter((x) => x.required && x.result !== 'pass').map((x) => OWE[x.type]);
  const own = BY_KIND[e.kind];
  return [...new Set([...need, ...(e.evidence.some((x) => OWE[x.type] === own && x.result === 'pass') ? [] : [own])])];
}
const NOTE = { broken: '以前通過，現在沒過', fail: '這次沒過', stale: '示範站更新過，要重走', unverified: '這次沒驗到', partial: '只驗到一部分', built: '後面做好了', lost: '原本的檢查不見了' };
function lackOf(e) {
  if (e.result === 'undecided') return '還沒決定怎麼做';
  const owes = owesOf(e); const note = NOTE[e.regressed ? 'broken' : e.result];
  return `欠${owes.join('、')}${note ? `（${note}）` : ''}`;
}
function redoOf(e) {
  if (e.result === 'undecided') return '先決定要不要做、怎麼做。';
  return `${owesOf(e).map((k) => ({ 示範站走查: '要在示範站從畫面走過這一條', 自動檢查: '要有一個驗到整條的自動檢查', 法規核對: '要有法規核對的紀錄', 有人實際試過: '要有人實際試過的紀錄' })[k]).join('；')}。`;
}

// 一筆查驗的結果，白話。頁面逐筆列出：哪一種、哪一天、哪一版示範站、結果。
export const PROOF_RESULT = { pass: '通過', partial: '通過，但只驗到這一條的一部分', fail: '沒過', stale: '通過，但示範站之後更新過，要重走', skipped: '這次因為外面的原因沒有跑', unverified: '這次讀不到結果', missing: '現在找不到這個檢查', none: '不算：例子改過，這個檢查對的是舊的說法', weak: '不算：證明不了這件事' };
export const PROOF_KIND = { demo_run: '示範站走查（每次更新後程式自動走）', demo_walk: '示範站走查（手動啟動，程式從畫面走）', auto_test: '自動檢查', data_check: '自動檢查（資料層）', law_check: '法規核對', human_walk: '有人實際試過', ceo_check: '有人實際試過' };

/** 例子的短標題：第一個標點之前的那幾個字，太長就截掉。完整的句子放在展開裡。 */
export function titleOf(text, max = 20) {
  let head = String(text).split(/[，；。（]/)[0].trim();
  // 太長而且有冒號：冒號前面夠長就用前面那一段，太短（例如「前提」）就用後面
  if (head.length > max && head.includes('：')) { const [a, ...b] = head.split('：'); head = a.length >= 5 ? a : b.join('：'); }
  return head.length > max ? `${head.slice(0, max - 1)}…` : head;
}

/** 一件事現在差在哪，一句話。做得到的回 null。 */
export function shortfall(c) {
  if (c.stage === 'can') return null;
  const must = c.examples.filter((e) => e.must);
  const bad = must.find((e) => e.regressed) ?? must.find((e) => e.result === 'fail');
  if (bad) return `${bad.regressed ? '壞了' : '這次沒過'}${bad.whole ? '' : `：${bad.text}`}`;
  if (c.bugs.length) { const bug = c.bugs.find((b) => b.text); return `有已知的錯${c.work === 'fixing' ? '，正在修' : ''}${bug ? `：${bug.text}` : ''}`; }
  const count = (...r) => must.filter((e) => r.includes(e.result)).length;
  if (c.stage === 'walk') return count('stale') ? '以前走過，示範站更新後要重走' : count('built') ? '還沒有從示範站的畫面走過' : '這次沒有驗到';
  const open = count('undecided');
  const left = count('none', 'lost') + open;
  const partly = count('partial');
  if (c.stage === 'half') return [left ? `${must.length} 條裡還有 ${left} 條沒做${open ? `，其中 ${open} 條還沒決定` : ''}` : '', partly ? `${partly} 條只驗到一部分` : ''].filter(Boolean).join('，') + (c.work ? '，正在做' : '');
  if (open === must.length) return '還沒決定要怎麼做';
  return c.work ? '正在做' : null;
}

// 能不能交給使用者用。總覽、清單、詳情與搜尋都只讀這一份，所以四個地方的結論不會不同。
// 擋住的原因照要緊的程度排：壞了、已知的錯，優先於任何通過的檢查；再來是還沒做、還沒決定、做好了但沒走過。
export const GATE = { broken: '壞了', bug: '有已知的錯', half: '做一部分', walk: '差走一次', todo: '還沒做', can: '做得到' };
export const GATES = Object.keys(GATE);

/** kind 是這件事歸哪一類（上面六種）；blocks 是每一種擋住的原因與條數；passed／total 是必要的例子驗過幾條。 */
export function gateOf(c) {
  const must = c.examples.filter((e) => e.must);
  const n = (...r) => must.filter((e) => !e.regressed && r.includes(e.result)).length;
  const blocks = [];
  const add = (kind, count, text) => { if (count) blocks.push({ kind, n: count, text }); };
  const broke = must.filter((e) => e.regressed);
  add('broken', broke.length, `壞了：以前走得通，示範站更新後走不通${broke[0]?.whole === false ? `（${broke[0].text}）` : ''}`);
  const bugs = [...new Set(c.bugs.map((b) => b.text).filter(Boolean))];
  add('bug', c.bugs.length, `有已知的錯${c.work === 'fixing' ? '，正在修' : ''}${bugs.length ? `：${bugs.join('；')}` : ''}`);
  add('failed', n('fail'), `${n('fail')} 條這次沒過`);
  const [missing, open, unwalked, partly] = [n('none', 'lost'), n('undecided'), n('built', 'stale', 'unverified'), n('partial')];
  add('missing', missing, missing === must.length ? '還沒做' : `${missing} 條還沒做`);
  add('undecided', open, `${open} 條還沒決定怎麼做`);
  add('partial', partly, `${partly} 條只驗到一部分`);
  add('unwalked', unwalked, unwalked === must.length ? '都做好了，還沒從示範站的畫面走過' : `${unwalked} 條做好了，還沒從示範站的畫面走過`);
  // 每一條都只有自動檢查通過、沒有一條從畫面走過的，也要走一次才算
  if (c.stage === 'walk' && !unwalked) blocks.push({ kind: 'unwalked', n: 0, text: '檢查都過了，還沒從示範站的畫面走過' });
  const kind = c.stage === 'broken' ? 'broken' : c.bugs.length ? 'bug' : c.stage;
  return { ok: c.stage === 'can', kind, blocks, passed: must.filter((e) => e.result === 'pass' && !e.flawed).length, total: must.length };
}

/** 清單窄欄用的幾個字。 */
export function gateBrief(g) {
  if (g.kind !== 'half') return GATE[g.kind];
  return `還差 ${g.total - g.passed} 條`;
}
