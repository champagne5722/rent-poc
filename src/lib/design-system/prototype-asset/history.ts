// 撤銷與修正的依據。每做一個動作，就把「做之前的整份樣子」記下來（state.history）；
// 「記錯了，改回來」與各處的「修正」都從這裡回到那個動作之前，不另外寫反向操作。

/** 按了之後，在同一行有「記錯了，改回來」的動作。 */
export const UNDOABLE: ReadonlySet<string> = new Set([
  'deliver', 'use', 'rent', 'split', 'creditToBuyer', 'endMandate', 'notify', 'clearMortgage', 'sell', 'transfer', 'depositToBuyer', 'depositBack',
  'addEntry', 'fixEntry', 'voidEntry', 'notSame', 'takeBack',
  'unendMandate', 'undeliver', 'back', 'refuse', 'putDoc', 'unBuyer', 'unuse', 'unnotify', 'unclear', 'unsell', 'untransfer',
]);
/** 各處的「修正」：每一個修正拿掉的是哪一種動作。 */
export const REVERT_OF: Readonly<Record<string, readonly string[]>> = {
  unuse: ['use'],
  undeliver: ['deliver'],
  unback: ['back'],
  toAgent: ['depositBack'],
  unBuyer: ['depositToBuyer'],
  unendMandate: ['endMandate'],
  unrefuse: ['refuse'],
  unsell: ['sell'],
  untransfer: ['transfer'],
  unnotify: ['notify'],
  unclear: ['clearMortgage'],
  dropDoc: ['putDoc'],
  uncollect: ['collect', 'addDepositAtAgent'],
  unexisting: ['existing'],
  unleave: ['leave'],
  agentFix: ['agentFee'],
};

const byId = (x: unknown[]) => x.every((i) => !!i && typeof i === 'object' && typeof (i as { id?: unknown }).id === 'string');
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const keysOf = (x: Record<string, unknown>) => Object.keys(x).filter((k) => x[k] !== undefined);
/**
 * 存成 JSON 會不會一樣：沒有值的欄位當作沒寫，欄位的順序也算。
 * 逐欄比，遇到第一個不同就停。delta 每一層都會問一次，整份轉成文字再比會慢好幾倍。
 */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const [x, y] = [keysOf(a), keysOf(b)];
  return x.length === y.length && x.every((k, i) => k === y[i] && same(a[k], b[k]));
}

/**
 * 一步改了什麼，寫成一行一件。清單裡有編號的項目照編號對，插在哪裡不算。
 * skip 是照其他資料算出來的欄位，比對時不看。
 */
export function delta(a: unknown, b: unknown, skip: ReadonlySet<string> = new Set(), path = ''): string[] {
  if (same(a, b)) return [];
  if (Array.isArray(a) && Array.isArray(b)) {
    if (byId(a) && byId(b)) {
      const old = new Map((a as { id: string }[]).map((x) => [x.id, x]));
      const now = new Set((b as { id: string }[]).map((x) => x.id));
      return [
        ...(b as { id: string }[]).flatMap((x) => (old.has(x.id) ? delta(old.get(x.id), x, skip, `${path}/${x.id}`) : [`+${path}/${x.id} ${JSON.stringify(x, (k, v) => (skip.has(k) ? undefined : v))}`])),
        ...[...old.keys()].filter((id) => !now.has(id)).map((id) => `-${path}/${id}`),
      ];
    }
    // 只往後接的清單（經過、通知過誰）：只看多了哪幾筆
    if (b.length > a.length && same(b.slice(0, a.length), a)) return b.slice(a.length).map((x) => `+${path} ${JSON.stringify(x)}`);
  }
  if (isObject(a) && isObject(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !skip.has(k)).flatMap((k) => delta(a[k], b[k], skip, `${path}/${k}`));
  return [`=${path} ${JSON.stringify(b)}`];
}

/** 做過的一步：哪個動作，和做之前的整份樣子（不含歷程本身）。 */
export interface Past {
  action: { type: string; [key: string]: unknown };
  before: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** 在畫面上一次做的是同一個號碼，和當時寫的那一句。起點資料的沒有。 */
  batch?: number;
  say?: string;
}
type Apply = (state: any, action: any) => { state: any; blocked: string }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** 重做時照當時的情況重算、可以和原本不同的欄位：編號計數、過戶那一刻的快照、「賣掉以後才記的」標記，和經過的文字。 */
const DERIVED: ReadonlySet<string> = new Set(['history', 'seq', 'atSale', 'late', 'lateSettle', 'endedAfterSale', 'lastDayAtSale', 'log']);

function idsIn(x: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(x)) x.forEach((v) => idsIn(v, out));
  else if (isObject(x))
    for (const [k, v] of Object.entries(x)) {
      if ((k === 'id' || k === 'dep') && typeof v === 'string') out.add(v);
      else if (k !== 'history') idsIn(v, out);
    }
  return out;
}
const at = (history: readonly Past[], now: unknown, i: number) => history[i + 1]?.before ?? now;

/** 撤得掉時給撤完的樣子；撤不掉時給後來哪一步要靠它。 */
export type Without = { state: any } | { blockedBy: Past; after: unknown }; // eslint-disable-line @typescript-eslint/no-explicit-any
/**
 * 把第 targets 步拿掉：回到最早那一步之前，再照原本的順序重做後面的每一步。
 * 後面任何一步做不了、指到被拿掉的東西，或改到的內容和原本不同，就整個不撤，不默默弄丟資料。
 */
export function without(history: readonly Past[], now: unknown, targets: readonly number[], apply: Apply): Without {
  const first = Math.min(...targets);
  const made = new Set<string>();
  for (const i of targets) {
    const old = idsIn(history[i].before);
    for (const id of idsIn(at(history, now, i))) if (!old.has(id)) made.add(id);
  }
  const effect = (a: unknown, b: unknown) => delta(a, b, DERIVED).filter((line) => ![...made].some((id) => line.includes(`/${id}/`)));
  let state = history[first].before;
  const kept: Past[] = history.slice(0, first);
  for (let i = first + 1; i < history.length; i++) {
    if (targets.includes(i)) continue;
    const step = history[i];
    const after = at(history, now, i);
    const blocked: Without = { blockedBy: step, after };
    if (Object.values(step.action).flat().some((v) => made.has(v as string))) return blocked;
    // 編號接原本的號，後面指到這一步產生的東西才找得到
    const before = { ...state, seq: Math.max(step.before.seq, state.seq) };
    let result;
    try {
      result = apply(before, step.action);
    } catch {
      return blocked;
    }
    if (result.blocked) return blocked;
    const [was, is] = [effect(step.before, after), effect(before, result.state)];
    // 時間往後走：拿掉前面的事之後可能多算出幾筆，但原本有的一筆都不能少
    const lost = step.action.type === 'goto' ? was.some((line) => !is.includes(line)) : was.join('\n') !== is.join('\n');
    if (lost) return blocked;
    kept.push({ ...step, before });
    state = result.state;
  }
  return { state: { ...state, history: kept } };
}
