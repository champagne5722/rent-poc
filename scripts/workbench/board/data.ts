// 看板資料的形狀，由 ../board.mjs 產生。
export type State = 'broken' | 'can' | 'walk' | 'half' | 'todo';
export type ScopeKey = 'owner' | 'others' | 'later';
export type ResultKey = 'pass' | 'flawed' | 'broken' | 'fail' | 'stale' | 'unverified' | 'partial' | 'built' | 'undecided' | 'lost' | 'none';
/** 一件事歸哪一類。和 State 的差別只有一個：有已知的錯自成一類，不管檢查過了幾條。 */
export type Kind = 'broken' | 'bug' | 'half' | 'walk' | 'todo' | 'can';
export type Block = { kind: 'broken' | 'bug' | 'failed' | 'missing' | 'undecided' | 'partial' | 'unwalked'; n: number; text: string };
export type Gate = { ok: boolean; kind: Kind; blocks: Block[]; passed: number; total: number; brief: string };
export type Example = { id: string; title: string; text: string; must: boolean; key: ResultKey; label: string; why: string[]; see: boolean; lack: string; redo: string; bugged: boolean; owes: string[]; proofs: { kind: string; when: string; version: string; result: string; basis: string; links: { label: string; href: string }[] }[] };
export type Ability = {
  name: string; gate: Gate; step: number | null;
  id: string; said: string[]; who: string; text: string; scope: ScopeKey; state: State; work: 'fixing' | 'building' | null; draft: boolean; short: string | null; split: boolean; known: string[];
  tally: { pass: number; flawed: number; undecided: number; recheck: number; failed: number; notYet: number }; examples: Example[];
};
export type Feature = { id: string; name: string; goal: string; abilities: Ability[]; designs: string[] };
export type Counts = { total: number; kinds: Record<Kind, number> } & Record<State, number>;
export type Move = { day: string; id: string; move: 'gained' | 'back' | 'closer' | 'lost'; from: State; to: State };
export type Scope = Counts & { name: string; draft: number; features: (Counts & { id: string; state: State })[]; bad: { id: string; since: string; days: number; late: boolean; said: string | null }[]; week: null | { since: string; events: Move[]; gained: string[]; lost: string[]; reset: number; blind: number; from: string | null; fromAt: string | null }; last: { id: string; day: string; to: State; same: boolean; why: string | null }[] };
export type DecisionState = State | 'none' | 'keep';
export type Decision = { id: string; text: string; own: boolean; needs: string[]; state: DecisionState; quote: { text: string; date: string; spoken: boolean } | null; missing: string[] };
export type Step = { step: string; state: State; abilities: string[]; kinds: Record<Kind, number> };
export type Board = {
  takenAt: string; staleHours: number; noteDays: number; fixDays: number; demo: string;
  broken: { key: string; name: string; error: string }[];
  sources: { name: string; ok: boolean; at: string; error: string | null }[];
  problems: string[]; hidden: number;
  note: null | { at: string; draft: boolean; principle: string; general: string[]; text: string; refs: { id: string; wrote: string | null }[]; next: { do: string; why: string; items: string[]; steps: number[]; warnings: string[] }[]; bugsOut: string[] };
  stuck: null | { at: number; step: string; rank: number; left: string[] };
  scopes: Record<ScopeKey, Scope>; features: Feature[]; path: Step[];
  needsYou: { title: string; questions: { text: string; context: string[]; options: string[]; recommended: string | null }[]; goal: string }[]; cardsRead: boolean; cardsUnmarked: number; pullsRead: boolean; strayWork: number;
  decisions: Decision[]; decisionsDraft: boolean;
  shipped: { at: string; text: string; feature: string | null }[]; small: number; streak: number; lastUpdate: string | null;
  prd: null | {
    promise: string; who: { who: string; problem: string; gets: string; decided: boolean }[]; notDoing: { text: string; decided: boolean }[];
    laws: { law: string; rule: string; effect: string }[]; lawNote: string; goals: { id: number; quote: string; scope: string }[];
  };
  diagrams: { slug: string; title: string; desc: string; scope: string; svg: string; nodes: { name: string; sub: string; state: State; abilities: string[] }[] }[];
  designs: Record<string, { title: string; question: string; reviewed: string; late: boolean; svg: string }>;
  business: null | {
    from: 'product' | 'draft'; title: string; core: string; why: { q: string; a: string }[]; gaps: string;
    chains: { way: string; contract: string; note: string }[]; platform: string; deciders: { who: string; can: string; basis: string }[];
    invariants: string[]; events: { event: string; who: string; changes: string; never: string }[];
    sources: { name: string; who: string; example: string }[]; sourceNotes: { q: string; a: string }[]; notDoing: string; tradeoffs: { chose: string; gave: string; why: string }[];
    cases: { summary: string; columns: string[]; rows: { name: string; cells: string[]; walk: string; gap: string; advice: string }[] };
  };
};

export const board: Board = JSON.parse(document.getElementById('board-data')!.textContent!);
export const featureById = new Map(board.features.map((f) => [f.id, f]));
export const abilityById = new Map(board.features.flatMap((f) => f.abilities.map((a) => [a.id, { ...a, feature: f }] as const)));
export const decisionById = new Map(board.decisions.map((d) => [d.id, d]));
export const isBroken = (key: string) => board.broken.find((b) => b.key === key);

const fmt = (opts: Intl.DateTimeFormatOptions) => (iso: string) => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hourCycle: 'h23', ...opts }).format(new Date(iso));
export const day = fmt({ month: 'numeric', day: 'numeric', weekday: 'short' });
export const clock = fmt({ month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 一件事、一步、一個功能、圖上一塊都用同一組詞。順序是做得到的在前。mean 是這個詞的意思，出現在圖例與篩選。 */
export const STATE: Record<State, { label: string; mean: string }> = {
  broken: { label: '壞了', mean: '以前走得通，示範站更新後走不通' },
  can: { label: '做得到', mean: '在示範站現在這一版，每一條都驗過' },
  walk: { label: '做好了，差走一次', mean: '每一條都做好了，只差在示範站現在這一版從畫面走過' },
  half: { label: '做一部分', mean: '有幾條驗過，其餘還沒做、只驗到一部分，或有已知的錯' },
  todo: { label: '還沒做', mean: '每一條都還沒做，或還沒決定要怎麼做' },
};
export const STATES = Object.keys(STATE) as State[];
/** 畫面上分的六類，由近到遠：做得到在前。mean 是這個詞的意思，出現在篩選與圖例的提示。 */
export const KIND: Record<Kind, { label: string; mean: string }> = {
  can: { label: STATE.can.label, mean: '每一條都在示範站現在這一版驗過，沒有已知的錯' },
  walk: { label: STATE.walk.label, mean: STATE.walk.mean },
  half: { label: STATE.half.label, mean: '有幾條驗過，其餘還沒做，或只驗到一部分' },
  bug: { label: '有已知的錯', mean: '有一個已經知道的錯還沒修好。檢查過了幾條都不算' },
  todo: { label: STATE.todo.label, mean: STATE.todo.mean },
  broken: { label: STATE.broken.label, mean: STATE.broken.mean },
};
export const KINDS = Object.keys(KIND) as Kind[];
/** 排「先看哪幾件」的順序：壞了與已知的錯最急。 */
export const URGENT_KINDS: Kind[] = ['broken', 'bug', 'half', 'walk', 'todo', 'can'];
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
/**
 * 這 7 天分兩句說，各自讀得懂：
 * text 是從哪一次算的結果起算、多了與退回幾件。沒有可以比的資料時不寫 0 件：0 件只留給真的有資料、而且沒有退回的時候。
 * last 是留著的紀錄裡最近一次退回：哪一件、哪一天、從什麼變成什麼；原因當時有記才寫，沒記就說沒有留下紀錄，不替它猜。
 */
export function weekSays(s: Scope) {
  const w = s.week;
  const one = s.last[0]; const a = one && abilityById.get(one.id);
  const last = one && a ? { id: one.id, name: a.name, text: `${md(one.day)} 從「做得到」變成「${STATE[one.to].label}」。${one.why ? `當時記下的原因：${one.why}。` : '原因沒有留下紀錄。'}${one.same ? '' : '那一天例子與檢查的標準也改過。'}` } : null;
  if (!w) return { sure: false, text: '還沒有以前的紀錄，沒有可比的資料。', last };
  if (!w.from) return { sure: false, text: `沒有可比的資料：${w.blind} 件的例子或檢查剛改過，這段期間退回幾件無法確認。`, last };
  const start = w.fromAt ? `${clock(w.fromAt)} 那一次算的結果` : md(w.from);
  return { sure: true, text: `從 ${start}起算${w.from > w.since ? '（那天例子與檢查改過，更早的不能比）' : ''}：多了 ${w.gained.length} 件做得到，退回 ${w.lost.length} 件${w.blind ? `；另外 ${w.blind} 件沒有可比的資料` : ''}。`, last };
}
/** 整件事的結論，每一頁都用這一句。 */
export const verdict = (a: Ability) => `${a.gate.ok ? '可以' : '還不能'}給${a.who}用`;
/** 幾類各幾件，接成一句：「有已知的錯 3、還沒做 2」。 */
const BRIEF: Record<Kind, string> = { can: '做得到', walk: '差走一次', half: '做一部分', bug: '有已知的錯', todo: '還沒做', broken: '壞了' };
/** 幾類各幾件，接成一句：「有已知的錯 3、還沒做 2」；全部同一類就寫「4 件都還沒做」。 */
export function tally(kinds: Record<Kind, number>, unit = '件') {
  const has = URGENT_KINDS.filter((k) => kinds[k]);
  if (has.length === 1) return `${kinds[has[0]]} ${unit}都${BRIEF[has[0]]}`;
  return has.map((k) => `${BRIEF[k]} ${kinds[k]}`).join('、');
}
export const kindsOf = (list: Ability[]) => Object.fromEntries(KINDS.map((k) => [k, list.filter((a) => a.gate.kind === k).length])) as Record<Kind, number>;
/** 你說過的事現在在哪：對得到事情的照那幾件算；對不到的、一直照做的原則各自成一類。 */
export const SAID: Record<DecisionState, { label: string; mean: string }> = {
  broken: { label: '壞了', mean: '做好過，現在壞了' }, can: { label: '可以試了', mean: '對到的每一件都做得到，可以去示範站試' },
  walk: { label: '做好了，差走一次', mean: STATE.walk.mean }, half: { label: '做一部分', mean: '對到的事有的好了，有的還沒' },
  todo: { label: '還沒做', mean: '對到的每一件都還沒做' }, none: { label: '還沒對到', mean: '還沒有對到哪一件事，土豆姐要補' }, keep: { label: '一直照做', mean: '是原則，沒有做完的一天' },
};
/** 排「還差哪幾件」的順序：壞了最急，其次是離做得到最近的。 */
export const URGENT: State[] = ['broken', 'half', 'walk', 'todo', 'can'];

/** 正在做的那幾件，修錯的在前。 */
export const workOf = (list: Ability[]) => list.filter((a) => a.work).sort((a, b) => Number(b.work === 'fixing') - Number(a.work === 'fixing'));
/** 對不到的一律說不知道，不說沒有。 */
export function strayNote(found: number) {
  if (!board.pullsRead) return '這次讀不到正在改的東西，不知道有沒有人在做。';
  if (board.strayWork) return `${found ? '另外有' : '沒有一項對得到這個範圍，但有'} ${board.strayWork} 項正在改，還不知道是哪件事，土豆姐要補。`;
  return found ? '' : '正在改的東西都對到別的範圍了。';
}
