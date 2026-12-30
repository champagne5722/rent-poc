// 出口守門測試共用的走法（#1720，PR #1740 盲審必改 2）。只給測試引用。
//
// 「走得通」的定義：從一格出發，只用真的路由，一步一步走到案件結束（終態）。
// 只讓狀態改變不算：兩格互跳、原地打轉都到不了終態，所以不會被當成出口。
//
// 做法：
// 1. 操作分成誰做的（actor）。業者自己能做的排前面；業者的操作都走不動時，才換別人（承租人、簽署人、期限經過）。
//    所以走完的路徑裡出現別人，就代表那一格是「在等那個人」，路徑寫得出等的是誰。
// 2. 每一步必須成功（狀態碼小於 400），而且走到沒到過的狀態。走回到過的狀態不算一步，換下一個操作。
// 3. 沒有任何操作能再往前、又還沒到終態，就是死路：回報每個操作被擋的狀態碼與代碼。
// 4. 標成最後手段（lastResort）的操作排在所有人的一般操作之後：一般的路走得通時不會用到它。
//    它是「放棄原本的流程、改走收尾」的操作（例如終止委託）。結論會寫明用了哪個最後手段，不和照常走完混在一起。
//
// 這是貪婪走法，不回頭：它說「走得通」一定是真的走到了終態；它說「走不通」可能是選錯了路，
// 所以死路要人看過，確認之後才登記進已知清單（附議題編號）。誤判只會往「多報死路」的方向錯。

/** 誰做的。operator 是經手案件的業者（或自管的出租人）；其餘是業者要等的人或事。 */
export type ExitActor = 'operator' | 'time' | 'tenant' | 'signer' | 'owner';

export const ACTOR_LABELS: Record<ExitActor, string> = {
  operator: '業者',
  time: '期限經過',
  tenant: '承租人',
  signer: '簽署人',
  owner: '屋主',
};

/** 換人的順序：業者先，其次是不必等人的期限，再來才是別人。 */
const ACTOR_ORDER: readonly ExitActor[] = ['operator', 'time', 'tenant', 'signer', 'owner'];

export interface ExitOp<S> {
  name: string;
  actor: ExitActor;
  /** 回 null 代表這一格不適用（例如沒有退租點交時不能確認）。 */
  run: (subject: S) => Promise<Response | null>;
  /** 最後手段：所有人的一般操作都走不動時才試。 */
  lastResort?: boolean;
}

export interface ExitWalk {
  /** 走到的終態；沒走到是 null。 */
  end: string | null;
  /** 走過的每一步。 */
  path: Array<{ op: string; actor: ExitActor; lastResort?: true }>;
  /** 停下來的那個狀態，每個操作的結果（狀態碼與代碼）。只有死路才有內容。 */
  blocked: string[];
  /** 停下來時的狀態。 */
  last: string;
}

export interface ExitWalkOptions<S> {
  subject: S;
  ops: ReadonlyArray<ExitOp<S>>;
  /** 現在的狀態，寫成一個字串。兩個字串相同就當成同一個狀態。 */
  snapshot: (subject: S) => Promise<string>;
  /** 這個狀態是不是終態；是的話回終態的名稱。 */
  endOf: (snapshot: string) => string | null;
  maxSteps?: number;
}

async function codeOf(res: Response): Promise<string> {
  try {
    const body = (await res.clone().json()) as { code?: unknown };
    return typeof body.code === 'string' ? ` ${body.code}` : '';
  } catch {
    return '';
  }
}

export async function walkToEnd<S>({ subject, ops, snapshot, endOf, maxSteps = 16 }: ExitWalkOptions<S>): Promise<ExitWalk> {
  const byActor = (list: ReadonlyArray<ExitOp<S>>) => ACTOR_ORDER.flatMap((actor) => list.filter((op) => op.actor === actor));
  const ordered = [...byActor(ops.filter((op) => !op.lastResort)), ...byActor(ops.filter((op) => op.lastResort))];
  const path: ExitWalk['path'] = [];
  let current = await snapshot(subject);
  const visited = new Set([current]);
  for (let step = 0; step <= maxSteps; step++) {
    const end = endOf(current);
    if (end !== null) return { end, path, blocked: [], last: current };
    const blocked: string[] = [];
    let moved = false;
    for (const op of ordered) {
      const res = await op.run(subject);
      if (res === null) continue;
      if (res.status >= 400) {
        blocked.push(`${ACTOR_LABELS[op.actor]}・${op.name}：${res.status}${await codeOf(res)}`);
        continue;
      }
      const next = await snapshot(subject);
      if (visited.has(next)) {
        blocked.push(`${ACTOR_LABELS[op.actor]}・${op.name}：${res.status}，${next === current ? '狀態沒有改變' : '回到走過的狀態'}`);
        current = next;
        continue;
      }
      visited.add(next);
      current = next;
      path.push({ op: op.name, actor: op.actor, ...(op.lastResort ? { lastResort: true as const } : {}) });
      moved = true;
      break;
    }
    if (!moved) return { end: null, path, blocked, last: current };
  }
  return { end: null, path, blocked: [`超過 ${maxSteps} 步還沒到終態`], last: current };
}

/** 路徑上除了業者還有誰。空陣列代表業者自己走得完。 */
export function waitsOn(walk: ExitWalk): ExitActor[] {
  return ACTOR_ORDER.filter((actor) => actor !== 'operator' && walk.path.some((p) => p.actor === actor));
}

/** 路徑上用到的最後手段。空陣列代表照一般的流程走完。 */
export function lastResortsOf(walk: ExitWalk): string[] {
  return walk.path.filter((p) => p.lastResort).map((p) => p.op);
}

/** 一格的結論，寫成一行：業者自己走得完、在等誰、靠哪個最後手段，或死路。 */
export function verdictOf(walk: ExitWalk): string {
  if (walk.end === null) return '死路';
  const others = waitsOn(walk);
  const resorts = lastResortsOf(walk);
  const how = others.length === 0 ? `業者自己走到${walk.end}` : `等${others.map((a) => ACTOR_LABELS[a]).join('、')}之後走到${walk.end}`;
  return resorts.length === 0 ? how : `${how}（一般的流程走不動，靠最後手段：${resorts.join('、')}）`;
}

/** 已知還沒修的死路：每一筆都要有議題編號。 */
export interface KnownDeadEnd<C> {
  issue: number;
  why: string;
  match: (cell: C) => boolean;
}

/**
 * 對照走訪結果與已知死路清單，回報兩種不一致：
 * - 沒登記的死路（新的洞）。
 * - 登記了卻走得通（已經修好，清單要拿掉）。
 */
export function compareWithKnown<C>(results: ReadonlyArray<{ cell: C; label: string; walk: ExitWalk }>, known: ReadonlyArray<KnownDeadEnd<C>>): { unlisted: string[]; stale: string[] } {
  const unlisted: string[] = [];
  const stale: string[] = [];
  for (const { cell, label, walk } of results) {
    const entry = known.find((k) => k.match(cell));
    if (walk.end === null && !entry) unlisted.push(`${label}\n    停在 ${walk.last}，走過：${walk.path.map((p) => p.op).join(' → ') || '（一步都沒走）'}\n    ${walk.blocked.join('\n    ')}`);
    if (walk.end !== null && entry) stale.push(`${label}：登記為 #${entry.issue} 的死路，現在${verdictOf(walk)}`);
  }
  return { unlisted, stale };
}
