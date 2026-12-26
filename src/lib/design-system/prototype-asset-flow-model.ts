// 資產流動原型的規則（假資料，記憶體內，不寫入資料）。純函式，沒有 I/O。
// 依據：使用者 2026-12-26「在建資產就是先把那個單位寫好」「使用狀態就是從你的單位底下的狀態往回推」。
// 三條規則：
//   1. 建資產時寫好單位，至少一個，名稱自己取。系統不自動產生單位。
//   2. 單位的狀態只看紀錄：有點交入住的合約是出租中，登記自住是自住，兩個都沒有是空置。
//   3. 資產的「使用」由單位往回推，不另外存。
// 出租、出售與委託代管走同一組五步，差別只寫在 KINDS；多一種流動就是多一筆定義。

export type FlowKind = 'rent' | 'sell' | 'agent';
export type ArrangeAction = FlowKind | 'self';
export type FlowWay = 'listing' | 'request' | 'direct';

export interface Unit {
  id: string;
  name: string;
}

export interface Asset {
  id: string;
  name: string;
  address: string;
  units: readonly Unit[];
  /** 持有的人與從哪天起。 */
  holder: string;
  heldSince: string;
  /** 不動產上的限制，例如抵押權。沒有時是空字串。 */
  limits: string;
  /** 已經過戶給別人的日期。 */
  transferredAt?: string;
}

/** 登記自住的紀錄。to 是最後一天。 */
export interface SelfUse {
  id: string;
  unitId: string;
  from: string;
  to?: string;
}

/** 一件流動。找到對方之前是招租、出售或申請；有對方之後才有案件。 */
export interface Flow {
  id: string;
  kind: FlowKind;
  assetId: string;
  unitIds: readonly string[];
  way: FlowWay;
  openedAt: string;
  /** 元。出租是月租金，出售是總價；委託代管沒有。 */
  amount?: number;
  deposit?: number;
  from: string;
  to?: string;
  /** 送申請給哪一家業者（還沒接受）。 */
  requestedTo?: string;
  counterpart?: string;
  caseAt?: string;
  sentAt?: string;
  signedAt?: string;
  effectiveAt?: string;
  endedAt?: string;
  stopped?: { at: string; reason: string };
}

export interface World {
  /** 示範日期。記錄點交、過戶或還屋時往後跳。 */
  today: string;
  me: string;
  assets: readonly Asset[];
  selfUses: readonly SelfUse[];
  flows: readonly Flow[];
  seq: number;
}

// ---- 日期 ----

const DAY = 86_400_000;
const ms = (date: string) => Date.parse(`${date}T00:00:00Z`);
export const addDays = (date: string, days: number) => new Date(ms(date) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((ms(to) - ms(from)) / DAY);
const latest = (...dates: string[]) => dates.reduce((a, b) => (a > b ? a : b));
/** 滿 n 年的前一天，例如 2027-01-01 起一年到 2027-12-31。 */
export const yearsLater = (date: string, years: number) => addDays(`${Number(date.slice(0, 4)) + years}${date.slice(4)}`, -1);

/** 合約到期前幾天起可以找下一位（建議值，可以改）。 */
export const NEXT_TENANT_DAYS = 90;

// ---- 流動的種類：五步相同，只有名稱不同 ----

export const STEPS = ['1. 定內容', '2. 找對方', '3. 簽文件', '4. 生效與管理', '5. 結束'] as const;

export interface KindDef {
  label: string;
  /** 對方的稱呼。 */
  party: string;
  /** 改變哪一個維度。 */
  changes: '使用' | '持有' | '管理';
  scope: 'units' | 'asset';
  caseLabel: string;
  document: string;
  status: { finding: string; waiting: string; running: string; ended: string };
  effect: { label: string; dialog: string };
  /** 會改變的是什麼，畫面上寫的字。 */
  subject: string;
  finish?: { label: string; dialog: string; step: string };
}

export const KINDS: Record<FlowKind, KindDef> = {
  rent: {
    label: '出租',
    party: '承租人',
    changes: '使用',
    subject: '單位的使用',
    scope: 'units',
    caseLabel: '租賃案件',
    document: '住宅租賃契約書',
    status: { finding: '招租中', waiting: '等點交', running: '出租中', ended: '已結束' },
    effect: { label: '記錄點交入住', dialog: '記錄之後，單位變成出租中。原本登記的自住在前一天結束。' },
    finish: { label: '記錄點交還屋', dialog: '記錄之後，單位變成空置。屋主搬回來時再登記自住。', step: '點交還屋' },
  },
  sell: {
    label: '出售',
    party: '買方',
    changes: '持有',
    subject: '整件資產的持有',
    scope: 'asset',
    caseLabel: '買賣案件',
    document: '買賣合約',
    status: { finding: '出售中', waiting: '等過戶', running: '已過戶', ended: '已過戶' },
    effect: { label: '記錄過戶完成', dialog: '記錄之後，這件資產換成買方持有，不再列在你的不動產。已經點交入住的合約由買方繼續。' },
  },
  agent: {
    label: '委託代管',
    party: '業者',
    changes: '管理',
    subject: '單位的管理',
    scope: 'units',
    caseLabel: '委託管理案件',
    document: '租賃住宅委託管理契約書',
    status: { finding: '等業者回覆', waiting: '等委託開始', running: '代管中', ended: '已結束' },
    effect: { label: '記錄委託開始', dialog: '記錄之後，管理這些單位的人換成業者。誰在用不會改變。' },
    finish: { label: '記錄委託結束', dialog: '記錄之後，這些單位改回自己管理。', step: '委託結束' },
  },
};

// ---- 一件流動走到哪一步 ----

export type Stage = 'finding' | 'drafting' | 'signing' | 'waiting' | 'running' | 'ended' | 'stopped';

export function stageOf(flow: Flow): Stage {
  if (flow.stopped) return 'stopped';
  if (flow.endedAt) return 'ended';
  // 出售在過戶那天就完成，沒有後面的管理
  if (flow.effectiveAt) return KINDS[flow.kind].finish ? 'running' : 'ended';
  if (flow.signedAt) return 'waiting';
  if (flow.sentAt) return 'signing';
  return flow.counterpart ? 'drafting' : 'finding';
}

/** 進行到第幾步（0 起算）。結束與停止時是 5。 */
export const stepOf = (flow: Flow): number => ({ finding: 1, drafting: 2, signing: 2, waiting: 3, running: 3, ended: 5, stopped: 5 })[stageOf(flow)];

export type Tone = 'neutral' | 'progress' | 'success' | 'warning' | 'error';

export function flowStatus(flow: Flow): { label: string; tone: Tone } {
  const { status } = KINDS[flow.kind];
  switch (stageOf(flow)) {
    case 'finding':
      return { label: status.finding, tone: 'progress' };
    case 'drafting':
    case 'signing':
      return { label: '簽約中', tone: 'progress' };
    case 'waiting':
      return { label: status.waiting, tone: 'warning' };
    case 'running':
      return { label: status.running, tone: 'success' };
    case 'ended':
      return { label: status.ended, tone: 'neutral' };
    case 'stopped':
      return { label: '已放棄', tone: 'neutral' };
  }
}

/** 還沒生效，也沒有停止。 */
export const isOpen = (flow: Flow) => ['finding', 'drafting', 'signing', 'waiting'].includes(stageOf(flow));
const isRunning = (flow: Flow) => stageOf(flow) === 'running';

export const assetOf = (world: World, id: string) => world.assets.find((a) => a.id === id);
export const flowOf = (world: World, id: string) => world.flows.find((f) => f.id === id);
const flowsOn = (world: World, unitId: string, kind: FlowKind) => world.flows.filter((f) => f.kind === kind && f.unitIds.includes(unitId));
const selfOn = (world: World, unitId: string) => world.selfUses.find((s) => s.unitId === unitId && s.from <= world.today && (!s.to || s.to >= world.today));
export const openSale = (world: World, assetId: string) => world.flows.find((f) => f.kind === 'sell' && f.assetId === assetId && isOpen(f));

export const unitNames = (world: World, flow: Flow): string => {
  const asset = assetOf(world, flow.assetId);
  if (!asset || KINDS[flow.kind].scope === 'asset') return '整件資產';
  return asset.units.filter((u) => flow.unitIds.includes(u.id)).map((u) => u.name).join('、');
};
/** 一件流動的名稱，例如「4 樓出租」「永和透天出售」。單位多時只寫數量，全部的名稱寫在內容裡。 */
export const flowTitle = (world: World, flow: Flow): string => {
  const asset = assetOf(world, flow.assetId);
  const { label, scope } = KINDS[flow.kind];
  if (scope === 'asset') return `${asset?.name ?? ''}${label}`;
  if (flow.unitIds.length === asset?.units.length && flow.unitIds.length > 1) return `全部 ${flow.unitIds.length} 個單位${label}`;
  return flow.unitIds.length > 2 ? `${flow.unitIds.length} 個單位${label}` : `${unitNames(world, flow)}${label}`;
};

// ---- 單位的狀態：只看紀錄 ----

export type UseState = 'overdue' | 'rented' | 'self' | 'idle';
export const USE_LABEL: Record<UseState, string> = { overdue: '逾期未還', rented: '出租中', self: '自住', idle: '空置' };
const USE_TONE: Record<UseState, Tone> = { overdue: 'error', rented: 'success', self: 'neutral', idle: 'warning' };

export interface UnitUse {
  state: UseState;
  /** 出租中或逾期未還時的那一份合約。 */
  lease?: Flow;
  self?: SelfUse;
  /** 空置幾天。沒有任何日期可以依據時是 undefined，畫面不寫天數。 */
  idleDays?: number;
  /** 還沒點交入住的下一筆出租。 */
  next?: Flow;
}

export function unitUse(world: World, unitId: string): UnitUse {
  const rents = flowsOn(world, unitId, 'rent');
  const next = rents.find(isOpen);
  const lease = rents.find(isRunning);
  if (lease) return { state: lease.to && lease.to < world.today ? 'overdue' : 'rented', lease, next };
  const self = selfOn(world, unitId);
  if (self) return { state: 'self', self, next };
  // 還屋日與自住結束日取較晚的；兩個都沒有時，從第一次公開刊登那天算
  const lastUsed = [...rents.flatMap((f) => (f.endedAt ? [f.endedAt] : [])), ...world.selfUses.flatMap((s) => (s.unitId === unitId && s.to && s.to < world.today ? [s.to] : []))].sort().at(-1);
  const listed = rents.filter((f) => f.way === 'listing').map((f) => f.openedAt).sort()[0];
  const since = lastUsed ?? listed;
  return { state: 'idle', idleDays: since === undefined ? undefined : daysBetween(since, world.today), next };
}

/** 資產的「使用」：單位都一樣時寫那個狀態；不一樣時寫最要注意的那一種和幾分之幾。 */
export function assetUse(world: World, asset: Asset): { label: string; tone: Tone } {
  const states = asset.units.map((u) => unitUse(world, u.id).state);
  const top = (['overdue', 'rented', 'self', 'idle'] as const).find((s) => states.includes(s)) ?? 'idle';
  const count = states.filter((s) => s === top).length;
  if (count === states.length) return { label: USE_LABEL[top], tone: USE_TONE[top] };
  const part = `${count}/${states.length}`;
  return { label: { overdue: `逾期未還 ${part}`, rented: `部分出租 ${part}`, self: `部分自住 ${part}`, idle: '' }[top], tone: USE_TONE[top] };
}

export function assetManager(world: World, asset: Asset): string {
  const running = world.flows.filter((f) => f.kind === 'agent' && f.assetId === asset.id && isRunning(f));
  if (running.length === 0) return '自己管理';
  return running.map((f) => (f.unitIds.length === asset.units.length ? `${f.counterpart}代管` : `${f.counterpart}代管 ${f.unitIds.length}/${asset.units.length}`)).join('、');
}

// ---- 能不能安排：不能時回原因 ----

export function blockedReason(world: World, asset: Asset, action: ArrangeAction, unitId?: string): string | null {
  const sale = openSale(world, asset.id);
  if (action === 'sell') return sale ? `已經有一筆出售（${flowStatus(sale).label}），先處理那一筆。` : null;
  if (!unitId) return null;
  const use = unitUse(world, unitId);
  if (action === 'agent') {
    const agent = flowsOn(world, unitId, 'agent').find((f) => isOpen(f) || isRunning(f));
    return agent ? `${agent.counterpart ?? agent.requestedTo}：${flowStatus(agent).label}` : null;
  }
  if (action === 'self') {
    if (use.lease) return '出租中，點交還屋後才能登記自住';
    return use.self ? '已經登記自住' : null;
  }
  if (sale?.signedAt) return '出售已經簽約，不能再招租';
  if (use.next) return `已經有一筆出租（${flowStatus(use.next).label}）`;
  if (use.state === 'rented' && use.lease?.to && daysBetween(world.today, use.lease.to) > NEXT_TENANT_DAYS)
    return `出租中，到 ${use.lease.to}。${addDays(use.lease.to, -NEXT_TENANT_DAYS)} 起可以找下一位`;
  return null;
}

/** 新的合約最早哪天起租：目前的合約到期的隔天，或今天。 */
export const earliestStart = (world: World, unitIds: readonly string[]): string =>
  latest(world.today, ...unitIds.flatMap((id) => {
    const to = unitUse(world, id).lease?.to;
    return to ? [addDays(to, 1)] : [];
  }));

/** 還不能記錄生效的原因：前一位承租人還沒還屋。 */
export function effectBlocked(world: World, flow: Flow): string | null {
  if (flow.kind !== 'rent') return null;
  const asset = assetOf(world, flow.assetId);
  const occupied = asset?.units.filter((u) => flow.unitIds.includes(u.id) && unitUse(world, u.id).lease) ?? [];
  return occupied.length > 0 ? `${occupied.map((u) => u.name).join('、')}還沒點交還屋，先記錄前一位承租人還屋。` : null;
}

// ---- 動作：每一個都回傳新的 World ----

const patchFlow = (world: World, id: string, patch: Partial<Flow>): World => ({ ...world, flows: world.flows.map((f) => (f.id === id ? { ...f, ...patch } : f)) });

export function addAsset(world: World, input: { name: string; address: string; units: readonly string[] }): { world: World; id: string } {
  const id = `new-${world.seq}`;
  const asset: Asset = { id, name: input.name, address: input.address, units: input.units.map((name, i) => ({ id: `${id}-u${i + 1}`, name })), holder: world.me, heldSince: world.today, limits: '' };
  return { world: { ...world, seq: world.seq + 1, assets: [asset, ...world.assets] }, id };
}

export type FlowInput = Pick<Flow, 'kind' | 'assetId' | 'unitIds' | 'way' | 'amount' | 'deposit' | 'from' | 'to' | 'requestedTo' | 'counterpart'>;

export function startFlow(world: World, input: FlowInput): { world: World; id: string } {
  const id = `flow-${world.seq}`;
  const flow: Flow = { ...input, id, openedAt: world.today, caseAt: input.counterpart ? world.today : undefined };
  return { world: { ...world, seq: world.seq + 1, flows: [flow, ...world.flows] }, id };
}

export function registerSelf(world: World, unitIds: readonly string[], from: string): World {
  return { ...world, seq: world.seq + 1, selfUses: [...unitIds.map((unitId) => ({ id: `self-${world.seq}-${unitId}`, unitId, from })), ...world.selfUses] };
}

export const endSelf = (world: World, unitId: string): World => {
  const current = selfOn(world, unitId);
  return { ...world, selfUses: world.selfUses.map((s) => (s === current ? { ...s, to: addDays(world.today, -1) } : s)) };
};

export const chooseParty = (world: World, id: string, counterpart: string): World => patchFlow(world, id, { counterpart, caseAt: world.today });
export const sendToSign = (world: World, id: string): World => patchFlow(world, id, { sentAt: world.today });
export const stopFlow = (world: World, id: string, reason = '自己放棄'): World => patchFlow(world, id, { stopped: { at: world.today, reason } });

/** 雙方簽完。出售簽完時，同一件資產還沒找到承租人的招租跟著停止。 */
export function completeSigning(world: World, id: string): World {
  const flow = flowOf(world, id);
  let next = patchFlow(world, id, { signedAt: world.today });
  if (flow?.kind === 'sell') for (const f of world.flows) if (f.kind === 'rent' && f.assetId === flow.assetId && stageOf(f) === 'finding') next = stopFlow(next, f.id, '出售已經簽約');
  return next;
}

/** 示範日期跳到約定的那一天（已經過了就用今天）。 */
export const effectDate = (world: World, flow: Flow) => latest(world.today, flow.from);
export const finishDate = (world: World, flow: Flow) => latest(world.today, flow.to ?? world.today);

export function takeEffect(world: World, id: string): World {
  const flow = flowOf(world, id);
  if (!flow) return world;
  const at = effectDate(world, flow);
  const next = { ...patchFlow(world, id, { effectiveAt: at }), today: at };
  // 住到前一天為止。還沒開始的自住（from 在這天之後）不動
  const endSelfUses = (unitIds: readonly string[]) => next.selfUses.map((s) => (unitIds.includes(s.unitId) && s.from <= at && (!s.to || s.to >= at) ? { ...s, to: addDays(at, -1) } : s));
  if (flow.kind === 'rent') return { ...next, selfUses: endSelfUses(flow.unitIds) };
  if (flow.kind === 'sell') {
    const asset = assetOf(world, flow.assetId);
    return {
      ...next,
      selfUses: endSelfUses(asset?.units.map((u) => u.id) ?? []),
      assets: next.assets.map((a) => (a.id === flow.assetId ? { ...a, holder: flow.counterpart ?? '', heldSince: at, transferredAt: at } : a)),
    };
  }
  return next;
}

export function finish(world: World, id: string): World {
  const flow = flowOf(world, id);
  if (!flow) return world;
  const at = finishDate(world, flow);
  return { ...patchFlow(world, id, { endedAt: at }), today: at };
}
