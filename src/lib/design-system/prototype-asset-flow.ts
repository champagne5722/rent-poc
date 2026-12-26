import type { DetailConfirm, DetailItem, DetailSection } from '@/components/reui/templates/DashboardDetailTemplate';
import { listValue, type FieldDef, type FormGroupDef, type FormValues } from '@/components/reui/templates/form-fields';
import type { ListTableData } from '@/components/reui/templates/list-table';
import type { PrototypeTemplateProps, Situations } from '@/components/reui/templates/PrototypeTemplate';
import { NAV_LABEL } from '@/lib/nav/labels';
import { SAVE_FAILED_MESSAGE } from '@/lib/properties/editor-form';
import { prototypeHref, prototypeShell } from './prototype-cases';
import {
  KINDS,
  NEXT_TENANT_DAYS,
  STEPS,
  USE_LABEL,
  addAsset,
  addDays,
  assetManager,
  assetOf,
  assetUse,
  blockedReason,
  chooseParty,
  completeSigning,
  daysBetween,
  earliestStart,
  effectBlocked,
  effectDate,
  endSelf,
  finish,
  finishDate,
  flowOf,
  flowStatus,
  flowTitle,
  isOpen,
  openSale,
  registerSelf,
  sendToSign,
  stageOf,
  startFlow,
  stepOf,
  stopFlow,
  takeEffect,
  unitNames,
  unitUse,
  yearsLater,
  type ArrangeAction,
  type Asset,
  type Flow,
  type FlowKind,
  type World,
} from './prototype-asset-flow-model';

// 資產流動的原型：建資產寫好單位 → 同一個入口選要做什麼 → 找對方、簽文件、生效 → 單位與資產的「使用」跟著變。
// 規則在 prototype-asset-flow-model.ts，這裡只有假資料、文字與版型要的資料。畫面全部用現有的版型，不另外做元件。
// 人名、地址與金額都是假的。入口的名稱「安排資產」、五步、90 天與業者名單是建議值，等使用者確認。

export const ASSET_FLOW_HREF = prototypeHref('/asset-flow');
export const NEW_ASSET_HREF = `${ASSET_FLOW_HREF}/new`;
export const assetHref = (id: string) => `${ASSET_FLOW_HREF}/assets/${id}`;
export const arrangeHref = (id: string) => `${assetHref(id)}/arrange`;
export const flowHref = (id: string) => `${ASSET_FLOW_HREF}/flows/${id}`;
export const ARRANGE_LABEL = '安排資產';

// ---- 假資料 ----

const ME = '王小明';
const TODAY = '2026-12-26';
const units = (assetId: string, names: readonly string[]) => names.map((name, i) => ({ id: `${assetId}-u${i + 1}`, name }));
const signed = (at: string) => ({ way: 'direct' as const, openedAt: at, caseAt: at, sentAt: at, signedAt: at, effectiveAt: at, from: at });

export const FIXTURE_WORLD: World = {
  today: TODAY,
  me: ME,
  seq: 100,
  assets: [
    { id: 'house', name: '永和四層透天', address: '新北市永和區示範路 12 號', units: units('house', ['1 樓', '2 樓', '3 樓', '4 樓']), holder: ME, heldSince: '2019-05-20', limits: '' },
    { id: 'flat', name: '大安兩房公寓', address: '臺北市大安區示範街 88 號 5 樓', units: units('flat', ['整間']), holder: ME, heldSince: '2021-08-02', limits: '抵押權：示範銀行' },
    { id: 'rooms', name: '板橋分租公寓', address: '新北市板橋區示範路 35 號 3 樓', units: units('rooms', ['A 房', 'B 房', 'C 房', 'D 房', 'E 房']), holder: ME, heldSince: '2022-03-15', limits: '' },
    { id: 'studio', name: '信義小宅', address: '臺北市信義區示範路 6 號 9 樓', units: units('studio', ['整間']), holder: ME, heldSince: '2024-11-01', limits: '' },
  ],
  selfUses: [{ id: 'self-1', unitId: 'house-u1', from: '2019-06-01' }],
  flows: [
    { id: 'flow-1', kind: 'rent', assetId: 'house', unitIds: ['house-u4'], amount: 18000, deposit: 36000, to: '2026-11-30', endedAt: '2026-12-01', counterpart: '許雅婷', ...signed('2025-12-01') },
    { id: 'flow-2', kind: 'rent', assetId: 'flat', unitIds: ['flat-u1'], amount: 42000, deposit: 84000, to: '2027-02-28', counterpart: '陳美玲', ...signed('2025-03-01') },
    { id: 'flow-3', kind: 'rent', assetId: 'rooms', unitIds: ['rooms-u1'], amount: 9500, deposit: 19000, to: '2027-10-31', counterpart: '江承恩', ...signed('2026-11-01') },
    { id: 'flow-4', kind: 'rent', assetId: 'rooms', unitIds: ['rooms-u2'], amount: 9800, deposit: 19600, to: '2026-12-20', counterpart: '莊凱文', ...signed('2025-12-21') },
    { id: 'flow-5', kind: 'rent', assetId: 'rooms', unitIds: ['rooms-u3'], amount: 9200, deposit: 18400, way: 'listing', openedAt: '2026-12-10', from: '2027-01-15', to: '2028-01-14' },
    { id: 'flow-6', kind: 'agent', assetId: 'rooms', unitIds: ['rooms-u1', 'rooms-u2', 'rooms-u3', 'rooms-u4', 'rooms-u5'], to: '2028-04-30', counterpart: '安心租賃管理', ...signed('2026-05-01') },
    { id: 'flow-7', kind: 'sell', assetId: 'studio', unitIds: [], amount: 16800000, way: 'listing', openedAt: '2026-12-05', from: '2027-02-15' },
  ],
};

const LONG_NAME = '桃園市中壢區中央西路二段整棟分租住宅（含地下二層平面車位編號 137 與屋頂儲藏室）';
/** 資料很多：60 件，第一件有 24 個名稱很長的單位。 */
export const LONG_WORLD: World = {
  ...FIXTURE_WORLD,
  assets: Array.from({ length: 60 }, (_, i) => {
    const id = `long-${i + 1}`;
    const names = Array.from({ length: i === 0 ? 24 : (i % 4) + 1 }, (_, u) => (i === 0 ? `${Math.floor(u / 4) + 1} 樓第 ${(u % 4) + 1} 間（附獨立衛浴、洗衣機與對外窗的大坪數格局）` : `${u + 1} 樓`));
    return { id, name: `${LONG_NAME}${i + 1}`, address: `桃園市中壢區中央西路二段 30 巷 12 弄 ${i + 1} 號`, units: units(id, names), holder: ME, heldSince: '2020-01-01', limits: '' };
  }),
  selfUses: [{ id: 'self-long', unitId: 'long-1-u1', from: '2020-02-01' }],
  flows: Array.from({ length: 12 }, (_, i) => ({ id: `long-flow-${i + 1}`, kind: 'rent' as const, assetId: 'long-1', unitIds: [`long-1-u${i + 5}`], amount: 12000, deposit: 24000, to: '2027-10-31', counterpart: '示範國際企業管理顧問股份有限公司桃園分公司', ...signed('2026-11-01') })),
};

/** 招租或出售時收到的詢問。 */
const INQUIRIES: Record<'rent' | 'sell', readonly { name: string; note: string }[]> = {
  rent: [
    { name: '林志豪', note: '希望 1 月起租，一個人住' },
    { name: '蔡宜庭', note: '希望租兩年，有一隻貓' },
    { name: '吳佩珊', note: '想先看屋，週末有空' },
  ],
  sell: [
    { name: '張家豪', note: '出價 1,650 萬元，需要貸款' },
    { name: '周怡君', note: '照開價，三月可以過戶' },
  ],
};
const AGENTS = ['安心租賃管理', '大安包租代管', '好日子租賃管理'].map((name) => ({ value: name, label: name }));

// ---- 文字 ----

const money = (value?: number) => (value === undefined ? '' : `${value.toLocaleString('en-US')} 元`);
const wan = (value?: number) => (value === undefined ? '' : `${(value / 10000).toLocaleString('en-US')} 萬元`);
const CASE_NOT_YET = '還沒有。選定對方之後才成立';

function unitItem(world: World, asset: Asset, unit: Asset['units'][number], run: Run): DetailItem {
  const use = unitUse(world, unit.id);
  const suffix = use.next ? `（${flowStatus(use.next).label}）` : undefined;
  if (asset.transferredAt) {
    // 過戶之後，屋主的紀錄只剩跟著走的合約
    return use.lease
      ? { id: unit.id, title: unit.name, note: `租給${use.lease.counterpart}，到 ${use.lease.to}。合約由${asset.holder}繼續`, meta: '合約由買方繼續', tone: 'done' }
      : { id: unit.id, title: unit.name, note: null, meta: '由買方登記', tone: 'todo' };
  }
  const base = { id: unit.id, title: unit.name, suffix, href: use.next ? flowHref(use.next.id) : use.lease ? flowHref(use.lease.id) : undefined };
  switch (use.state) {
    case 'overdue':
    case 'rented':
      return { ...base, note: `租給${use.lease?.counterpart}，到 ${use.lease?.to}`, meta: USE_LABEL[use.state], tone: use.state === 'overdue' ? 'error' : 'done' };
    case 'self':
      return {
        ...base,
        note: `${use.self?.from} 起`,
        meta: USE_LABEL.self,
        tone: 'done',
        action: {
          label: '結束自住',
          variant: 'secondary',
          dialog: { title: `結束${unit.name}的自住？`, description: '單位會變成空置，從今天開始算天數。之後可以再登記自住。', confirm: '結束自住', cancel: '取消' },
          result: `${unit.name}已經結束自住，現在是空置。`,
          onConfirm: () => run((w) => endSelf(w, unit.id)),
        },
      };
    case 'idle':
      return { ...base, note: use.idleDays === undefined ? '沒有使用紀錄' : `空置 ${use.idleDays} 天`, meta: USE_LABEL.idle, tone: 'todo' };
  }
}

/** 資產頁的下一步：最要緊的一件。 */
function assetLead(world: World, asset: Asset): { headline: string; detail?: string; link?: { label: string; href: string } } {
  if (asset.transferredAt) return { headline: `${asset.transferredAt} 已經過戶給${asset.holder}`, detail: '這件資產不在你名下，所以不能再安排。' };
  const uses = asset.units.map((unit) => ({ unit, ...unitUse(world, unit.id) }));
  const overdue = uses.find((u) => u.state === 'overdue');
  if (overdue?.lease) return { headline: `${overdue.unit.name}逾期未還`, detail: `合約 ${overdue.lease.to} 到期，承租人還沒點交還屋。`, link: { label: '前往這一筆出租', href: flowHref(overdue.lease.id) } };
  const open = world.flows.find((f) => f.assetId === asset.id && isOpen(f));
  if (open) return { headline: flowLead(world, open).headline, detail: flowTitle(world, open), link: { label: `前往${KINDS[open.kind].label}`, href: flowHref(open.id) } };
  const ending = uses.find((u) => u.lease?.to && daysBetween(world.today, u.lease.to) <= NEXT_TENANT_DAYS);
  if (ending?.lease) return { headline: `${ending.unit.name}的合約 ${ending.lease.to} 到期`, detail: `到期前 ${NEXT_TENANT_DAYS} 天起，可以先找下一位承租人。` };
  const idle = uses.filter((u) => u.state === 'idle');
  if (idle.length > 0) return { headline: `有 ${idle.length} 個單位空置`, detail: '可以出租、登記自住，或整件資產出售。' };
  return { headline: '目前沒有要處理的事' };
}

/** 一件流動的下一步。 */
function flowLead(world: World, flow: Flow): { headline: string; detail?: string } {
  const kind = KINDS[flow.kind];
  const names = unitNames(world, flow);
  const asset = assetOf(world, flow.assetId);
  if (flow.kind !== 'sell' && asset?.transferredAt && !flow.endedAt && !flow.stopped) return { headline: `${asset.transferredAt} 起由${asset.holder}繼續`, detail: '資產已經過戶，之後由買方處理。' };
  switch (stageOf(flow)) {
    case 'finding':
      if (flow.kind === 'agent') return { headline: `等${flow.requestedTo}回覆`, detail: '業者接受之後，才會成立委託管理案件。' };
      return { headline: `收到 ${INQUIRIES[flow.kind].length} 筆詢問，選一位${kind.party}`, detail: `選定之後，才會成立${kind.caseLabel}。` };
    case 'drafting':
      return { headline: '把合約送給雙方簽名', detail: `${kind.party}是${flow.counterpart}。` };
    case 'signing':
      return { headline: '等雙方簽名' };
    case 'waiting':
      return { headline: `${flow.kind === 'rent' ? '約定起租日' : flow.kind === 'sell' ? '預計過戶日' : '委託開始日'}是 ${flow.from}`, detail: effectBlocked(world, flow) ?? undefined };
    case 'running':
      return flow.to && flow.to < world.today ? { headline: `${flow.to} 已經到期，還沒結束`, detail: flow.kind === 'rent' ? '承租人搬走並點交還屋之後，記錄還屋。' : undefined } : { headline: `${flowStatus(flow).label}，到 ${flow.to}` };
    case 'ended':
      if (flow.kind === 'sell') return { headline: `已經過戶給${flow.counterpart}` };
      return { headline: flow.kind === 'rent' ? `${names}已經點交還屋` : '委託已經結束' };
    case 'stopped':
      return { headline: '這一筆已經放棄', detail: `原因：${flow.stopped?.reason}` };
  }
}

// ---- 版型要的資料 ----

/** 改記憶體裡的假資料。 */
export type Run = (update: (world: World) => World) => void;

const LIST_SITUATIONS = [
  { id: 'normal', label: '一般' },
  { id: 'empty', label: '沒有資料' },
  { id: 'long', label: '資料很多' },
  { id: 'loading', label: '載入中' },
  { id: 'error', label: '載入失敗' },
] as const;
const DETAIL_SITUATIONS = [LIST_SITUATIONS[0], LIST_SITUATIONS[3], LIST_SITUATIONS[4]];
const FORM_SITUATIONS = [LIST_SITUATIONS[0], { id: 'failed', label: '送出失敗' }] as const;
export const ASSET_FLOW_SITUATIONS: readonly string[] = LIST_SITUATIONS.map((s) => s.id);
/** 網址帶這個狀況時，主元件把假資料換回一開始的樣子。 */
export const RESET_STATE = 'reset';

const situationsFor = (href: string, options: readonly { id: string; label: string }[], state?: string): Situations => ({
  label: '切換要看的狀況',
  current: options.find((o) => o.id === state)?.id ?? 'normal',
  options: options.map((o) => ({ ...o, href: o.id === 'normal' ? href : `${href}?state=${o.id}` })),
});
const RESET: Situations = { label: '回到一開始的內容', current: '', options: [{ id: RESET_STATE, label: '重新開始', href: `${ASSET_FLOW_HREF}?state=${RESET_STATE}` }] };

function shell() {
  const base = prototypeShell('properties');
  const groups = base.menu.groups.map((group) => ({ ...group, items: group.items.map((item) => (item.key === base.selected ? { ...item, href: ASSET_FLOW_HREF } : item)) }));
  // 這份原型是屋主自己在看
  return { ...base, org: ME, user: { name: ME, org: ME }, menu: { ...base.menu, groups } };
}

const common = (world: World) => ({
  mark: { title: '原型，假資料', note: `示範日期 ${world.today}。內容都是假的，操作不會存檔，重新整理就回到一開始。` },
  shell: shell(),
  parent: { label: NAV_LABEL.properties, href: ASSET_FLOW_HREF },
});
const failedState = (href: string) => ({ kind: 'error' as const, text: '資料載入失敗，請再試一次。', retry: { label: '重新載入', href } });

function table(world: World, id: string, label: string, assets: readonly Asset[], emptyText: string): ListTableData {
  return {
    id,
    label,
    columns: [
      { key: 'name', label: '資產', kind: 'title' },
      { key: 'use', label: '使用', kind: 'status' },
      { key: 'doing', label: '進行中的事', kind: 'text' },
      { key: 'manager', label: '管理', kind: 'text' },
      { key: 'units', label: '單位', kind: 'text' },
      { key: 'address', label: '地址', kind: 'text', hidden: true },
    ],
    rows: assets.map((asset) => ({
      id: asset.id,
      href: assetHref(asset.id),
      values: {
        name: asset.name,
        use: asset.transferredAt ? { label: '已過戶', tone: 'neutral' as const } : assetUse(world, asset),
        doing: world.flows.filter((f) => f.assetId === asset.id && isOpen(f)).map((f) => (KINDS[f.kind].scope === 'asset' ? flowStatus(f).label : `${unitNames(world, f)}${flowStatus(f).label}`)).join('、') || undefined,
        manager: asset.transferredAt ? undefined : assetManager(world, asset),
        units: `${asset.units.length} 個`,
        address: asset.address,
      },
    })),
    facets: [],
    search: { label: '搜尋資產或地址', placeholder: '資產或地址', keys: ['name', 'address'] },
    emptyText,
    noMatchText: '沒有符合的資產。',
  };
}

function listPage(world: World, state?: string): PrototypeTemplateProps {
  const shown = state === 'empty' || state === 'loading' || state === 'error' ? [] : world.assets;
  return {
    ...common(world),
    parent: undefined,
    title: NAV_LABEL.properties,
    description: '看每一件資產現在誰在用，還有哪些事在進行。',
    situations: [situationsFor(ASSET_FLOW_HREF, LIST_SITUATIONS, state), RESET],
    list: {
      action: { label: '登錄資產', href: NEW_ASSET_HREF },
      status: state === 'loading' ? { kind: 'loading' } : state === 'error' ? failedState(ASSET_FLOW_HREF) : undefined,
      tables: [
        table(world, 'mine', '我的資產', shown.filter((a) => !a.transferredAt), '還沒有資產。登錄第一件資產，並寫好它有哪些單位。'),
        table(world, 'moved', '已過戶', shown.filter((a) => a.transferredAt), '沒有已經過戶的資產。'),
      ],
    },
  };
}

const LEAVE = { title: '確定離開這一頁？', description: '填寫的內容還沒有送出，離開後不會保留。', confirm: '離開', cancel: '繼續填寫' };
const wait = () => new Promise((resolve) => setTimeout(resolve, 400));

function newAssetPage(world: World, run: Run, state?: string): PrototypeTemplateProps {
  const groups: FormGroupDef[] = [
    {
      id: 'basic',
      title: '基本資料',
      rows: [
        [{ kind: 'text', name: 'name', label: '資產名稱', required: '請輸入資產名稱', placeholder: '例：永和四層透天' }],
        [{ kind: 'text', name: 'address', label: '完整地址', required: '請輸入地址', placeholder: '例：新北市永和區示範路 12 號' }],
      ],
    },
    {
      id: 'units',
      title: '單位',
      rows: [
        [
          {
            kind: 'lines',
            name: 'units',
            label: '有哪些單位',
            itemLabel: '單位',
            addLabel: '新增一個單位',
            required: '請至少寫一個單位',
            placeholder: '例：1 樓、A 房、整間',
            description: '會分開使用的地方各寫一個。整間一起用的，寫一個就好。',
            validate: (value) => (new Set(listValue(value)).size === listValue(value).length ? null : '單位的名稱不能重複'),
          },
        ],
      ],
    },
  ];
  return {
    ...common(world),
    title: '登錄資產',
    situations: situationsFor(NEW_ASSET_HREF, FORM_SITUATIONS, state),
    form: {
      idPrefix: 'asset-new',
      groups,
      initialValues: { name: '', address: '', units: '' },
      submit: {
        label: '建立資產',
        run: async (values) => {
          await wait();
          if (state === 'failed') return { kind: 'failed', message: SAVE_FAILED_MESSAGE };
          const input = { name: values.name.trim(), address: values.address.trim(), units: listValue(values.units) };
          run((w) => addAsset(w, input).world);
          return { kind: 'done', href: assetHref(addAsset(world, input).id) };
        },
      },
      cancel: { label: '取消', href: ASSET_FLOW_HREF },
      leave: LEAVE,
    },
  };
}

const RESULT_CANCEL = '取消';

function flowRows(world: World, flows: readonly Flow[]): DetailItem[] {
  return flows.map((flow) => ({
    id: flow.id,
    title: flowTitle(world, flow),
    href: flowHref(flow.id),
    note: [flow.counterpart ?? flow.requestedTo, `${flow.effectiveAt ?? flow.from}${flow.to ? ` 到 ${flow.to}` : ''}`].filter(Boolean).join('，'),
    meta: flowStatus(flow).label,
    tone: stageOf(flow) === 'ended' ? 'done' : stageOf(flow) === 'stopped' ? 'todo' : 'current',
  }));
}

function assetPage(world: World, asset: Asset, run: Run, state?: string): PrototypeTemplateProps {
  const href = assetHref(asset.id);
  const flows = world.flows.filter((f) => f.assetId === asset.id);
  const live = flows.filter((f) => isOpen(f) || stageOf(f) === 'running');
  const past = flows.filter((f) => !live.includes(f));
  const uses = asset.units.map((u) => unitUse(world, u.id));
  const sections: DetailSection[] = [
    { id: 'units', title: '單位', count: `${asset.units.length}`, block: { kind: 'items', items: asset.units.map((unit) => unitItem(world, asset, unit, run)) } },
    { id: 'live', title: '進行中', block: live.length > 0 ? { kind: 'items', items: flowRows(world, live) } : { kind: 'text', text: '沒有進行中的出租、出售或委託。' } },
  ];
  if (past.length > 0) sections.push({ id: 'past', title: '已結束', block: { kind: 'items', items: flowRows(world, past) } });
  return {
    ...common(world),
    title: asset.name,
    situations: situationsFor(href, DETAIL_SITUATIONS, state),
    detail: {
      state: state === 'loading' ? { kind: 'loading' } : state === 'error' ? failedState(href) : undefined,
      status: asset.transferredAt ? { label: '已過戶', tone: 'neutral' } : assetUse(world, asset),
      context: asset.address,
      lead: assetLead(world, asset),
      actionLink: asset.transferredAt ? undefined : { label: ARRANGE_LABEL, href: arrangeHref(asset.id) },
      facts: [
        { label: '持有', value: `${asset.holder}，${asset.heldSince} 起` },
        { label: '使用', value: asset.transferredAt ? '由買方登記' : (['rented', 'overdue', 'self', 'idle'] as const).map((s) => ({ s, n: uses.filter((u) => u.state === s).length })).filter((x) => x.n > 0).map((x) => `${USE_LABEL[x.s]} ${x.n}`).join('、') },
        { label: '管理', value: asset.transferredAt ? '由買方登記' : assetManager(world, asset) },
        { label: '限制', value: asset.limits || '沒有登記' },
      ],
      sections,
    },
  };
}

// ---- 安排資產：同一個入口 ----

const ACTIONS: readonly { value: ArrangeAction; label: string }[] = [
  { value: 'rent', label: '出租' },
  { value: 'sell', label: '出售' },
  { value: 'self', label: '登記自住' },
  { value: 'agent', label: '找業者代管' },
];
const actionOf = (values: FormValues) => values.action as ArrangeAction | '';
const is = (...actions: ArrangeAction[]) => (values: FormValues) => !actions.includes(values.action as ArrangeAction);

/** 這次安排的單位。只有一個單位的資產不用選。 */
const pickedUnits = (asset: Asset, values: FormValues): string[] => (asset.units.length === 1 ? [asset.units[0].id] : listValue(values.units));

export function arrangeGroups(world: World, asset: Asset): FormGroupDef[] {
  const only = asset.units.length === 1 ? asset.units[0] : undefined;
  const sale = openSale(world, asset.id);
  const leased = asset.units.filter((u) => unitUse(world, u.id).lease);
  const start = (values: FormValues) => earliestStart(world, pickedUnits(asset, values));
  const direct = (values: FormValues) => values.way === 'direct';
  const hint = (values: FormValues): string | undefined => {
    switch (actionOf(values)) {
      case 'rent':
        return sale ? '這件資產同時在出售。出售先簽約，還沒找到承租人的招租就會結束。' : undefined;
      case 'sell':
        return `整件資產一起出售，不用選單位。${leased.length > 0 ? `${leased.map((u) => u.name).join('、')}已經出租，過戶後合約由買方繼續。沒有公證而且超過五年，或沒有期限的合約除外（民法第 425 條）。` : ''}`;
      case 'self':
        return '自己登記就完成，不用找對方，也沒有案件。';
      case 'agent':
        return '誰在用不會改變，只換管理的人。';
      default:
        return undefined;
    }
  };
  const rentAndSell = is('rent', 'sell');
  const rows: FieldDef[][] = [
    [
      {
        kind: 'date',
        name: 'from',
        label: '開始日',
        required: '請選開始日',
        hidden: is('rent', 'agent'),
        description: (v) => (actionOf(v) === 'rent' && start(v) > world.today ? `目前的合約到期後才能起租，最早 ${start(v)}` : undefined),
        validate: (value, v) => (actionOf(v) === 'rent' && value < start(v) ? `最早 ${start(v)}` : null),
      },
      { kind: 'date', name: 'to', label: '結束日', required: '請選結束日', hidden: is('rent', 'agent'), validate: (value, v) => (value > (v.from ?? '') ? null : '結束日要晚於開始日') },
    ],
    [
      { kind: 'number', name: 'rent', label: '月租金（元）', required: '請填月租金', min: 1, hidden: is('rent') },
      { kind: 'number', name: 'deposit', label: '押金（元）', required: '請填押金，沒有收就填 0', min: 0, hidden: is('rent'), description: '最多兩個月租金', validate: (value, v) => (Number(value) > Number(v.rent) * 2 ? '押金不能超過兩個月租金' : null) },
    ],
    [
      { kind: 'number', name: 'price', label: '售價（萬元）', required: '請填售價', min: 1, hidden: is('sell') },
      { kind: 'date', name: 'transfer', label: '預計過戶日', required: '請選預計過戶日', hidden: is('sell'), validate: (value) => (value < world.today ? '不能早於今天' : null) },
    ],
    [{ kind: 'date', name: 'selfFrom', label: '從哪天開始自住', required: '請選日期', hidden: is('self'), validate: (value) => (value > world.today ? '還沒開始住，等住進去再登記' : null) }],
  ];
  return [
    {
      id: 'action',
      rows: [
        [
          {
            kind: 'choice',
            name: 'action',
            label: '要做什麼',
            required: '請選要做什麼',
            options: ACTIONS,
            clears: ['units', 'way', 'party'],
            description: hint,
            // 不用選單位的情況，擋下的原因寫在這裡
            validate: (value) => (value === 'sell' ? blockedReason(world, asset, 'sell') : only ? blockedReason(world, asset, value as ArrangeAction, only.id) : null),
          },
        ],
        [
          {
            kind: 'checks',
            name: 'units',
            label: '哪些單位',
            required: '請至少選一個單位',
            hidden: (v) => !!only || !v.action || v.action === 'sell',
            options: (v) =>
              asset.units.map((unit) => {
                const use = unitUse(world, unit.id);
                return { value: unit.id, label: unit.name, description: use.idleDays !== undefined ? `空置 ${use.idleDays} 天` : use.state === 'self' && v.action === 'rent' ? '自住，承租人入住時自動結束' : USE_LABEL[use.state], disabledReason: v.action ? blockedReason(world, asset, v.action as ArrangeAction, unit.id) : null };
              }),
          },
        ],
        [
          {
            kind: 'choice',
            name: 'way',
            label: '找到對方了嗎',
            required: '請選一個',
            hidden: rentAndSell,
            options: (v) => [
              { value: 'listing', label: '還沒，先公開刊登' },
              { value: 'direct', label: v.action === 'sell' ? '已經有買方' : '已經有承租人' },
            ],
            clears: ['party'],
            description: (v) => (direct(v) ? '跳過刊登，直接成立案件。' : v.way === 'listing' ? '刊登不是案件。選定對方之後才成立案件。' : undefined),
          },
        ],
        [{ kind: 'text', name: 'party', label: '對方姓名', required: '請填對方姓名', hidden: (v) => rentAndSell(v) || !direct(v) }],
        [{ kind: 'select', name: 'agent', label: '送申請給哪一家業者', required: '請選業者', placeholder: '選業者', options: AGENTS, hidden: is('agent') }],
      ],
    },
    { id: 'terms', title: '內容', rows },
  ];
}

export const arrangeSubmitLabel = (values: FormValues): string => {
  switch (actionOf(values)) {
    case 'self':
      return '登記自住';
    case 'agent':
      return '送出申請';
    case 'rent':
    case 'sell':
      return values.way === 'direct' ? '建立案件' : '公開刊登';
    default:
      return '下一步';
  }
};

/** 表單的值換成一件流動的內容。 */
export function flowInputOf(asset: Asset, values: FormValues): Parameters<typeof startFlow>[1] {
  const kind = values.action as FlowKind;
  const base = { kind, assetId: asset.id, unitIds: kind === 'sell' ? [] : pickedUnits(asset, values) };
  if (kind === 'agent') return { ...base, way: 'request', requestedTo: values.agent, from: values.from, to: values.to };
  const way = values.way === 'direct' ? ('direct' as const) : ('listing' as const);
  const counterpart = way === 'direct' ? values.party.trim() : undefined;
  if (kind === 'sell') return { ...base, way, counterpart, amount: Number(values.price) * 10000, from: values.transfer };
  return { ...base, way, counterpart, amount: Number(values.rent), deposit: Number(values.deposit), from: values.from, to: values.to };
}

export function arrangeDefaults(world: World, asset: Asset): FormValues {
  const from = latestStart(world, asset);
  return { action: '', units: '', way: '', party: '', agent: '', from, to: yearsLater(from, 1), rent: '', deposit: '', price: '', transfer: addDays(world.today, 60), selfFrom: world.today };
}
/** 開始日的預設：一週後；只有一個單位而且還在出租時，是合約到期的隔天。 */
const latestStart = (world: World, asset: Asset) => {
  const soon = addDays(world.today, 6);
  const earliest = asset.units.length === 1 ? earliestStart(world, [asset.units[0].id]) : world.today;
  return earliest > soon ? earliest : soon;
};

function arrangePage(world: World, asset: Asset, run: Run, state?: string): PrototypeTemplateProps {
  const href = arrangeHref(asset.id);
  return {
    ...common(world),
    parent: { label: asset.name, href: assetHref(asset.id) },
    title: ARRANGE_LABEL,
    situations: situationsFor(href, FORM_SITUATIONS, state),
    form: {
      idPrefix: 'arrange',
      groups: arrangeGroups(world, asset),
      initialValues: arrangeDefaults(world, asset),
      submit: {
        label: arrangeSubmitLabel,
        run: async (values) => {
          await wait();
          if (state === 'failed') return { kind: 'failed', message: SAVE_FAILED_MESSAGE };
          if (values.action === 'self') {
            run((w) => registerSelf(w, pickedUnits(asset, values), values.selfFrom));
            return { kind: 'done', href: assetHref(asset.id) };
          }
          const input = flowInputOf(asset, values);
          run((w) => startFlow(w, input).world);
          return { kind: 'done', href: flowHref(startFlow(world, input).id) };
        },
      },
      cancel: { label: '取消', href: assetHref(asset.id) },
      leave: LEAVE,
      unavailable: asset.transferredAt ? `這件資產已經過戶給${asset.holder}，不能再安排。` : undefined,
    },
  };
}

// ---- 一件流動：五步 ----

function flowAction(world: World, flow: Flow, run: Run): DetailConfirm | undefined {
  // 資產已經過戶：後面由買方處理
  if (assetOf(world, flow.assetId)?.transferredAt) return undefined;
  const kind = KINDS[flow.kind];
  const make = (label: string, description: string, result: string, update: (w: World) => World, extra: Partial<DetailConfirm> = {}): DetailConfirm => ({
    label,
    variant: 'primary',
    dialog: { title: `${label}？`, description, confirm: label, cancel: RESULT_CANCEL },
    result,
    onConfirm: () => run(update),
    ...extra,
  });
  switch (stageOf(flow)) {
    case 'finding':
      return flow.kind === 'agent' ? make('示範：業者接受', `代替${flow.requestedTo}按下接受。正式的產品由業者自己按。`, `${flow.requestedTo}已經接受，委託管理案件成立。`, (w) => chooseParty(w, flow.id, flow.requestedTo ?? '')) : undefined;
    case 'drafting':
      return make('送出簽名', `合約會送給你和${flow.counterpart}簽名。`, '已經送出，等雙方簽名。', (w) => sendToSign(w, flow.id));
    case 'signing':
      return make('示範：雙方簽完', '代替雙方簽名。正式的產品由雙方各自簽。', '雙方都簽完了。', (w) => completeSigning(w, flow.id));
    case 'waiting': {
      const at = effectDate(world, flow);
      return make(kind.effect.label, `${kind.effect.dialog}示範日期會到 ${at}。`, `已經記錄，日期是 ${at}。`, (w) => takeEffect(w, flow.id), { disabledReason: effectBlocked(world, flow) ?? undefined });
    }
    case 'running': {
      const at = finishDate(world, flow);
      return kind.finish && make(kind.finish.label, `${kind.finish.dialog}示範日期會到 ${at}。`, `已經記錄，日期是 ${at}。`, (w) => finish(w, flow.id));
    }
    default:
      return undefined;
  }
}

function stepItems(world: World, flow: Flow): DetailItem[] {
  const kind = KINDS[flow.kind];
  const at = stepOf(flow);
  const notes: (string | undefined)[] = [
    `${flow.openedAt} 填好`,
    flow.way === 'direct' ? `已經有${kind.party}，跳過刊登` : flow.counterpart ? `${flow.counterpart}，${flow.caseAt} 選定` : flow.way === 'listing' ? `${flow.openedAt} 公開刊登` : `${flow.openedAt} 送申請給${flow.requestedTo}`,
    flow.signedAt ? `${flow.signedAt} 簽完` : kind.document,
    flow.effectiveAt ? `${flow.effectiveAt} 起，「${kind.changes}」已經改變` : `${kind.effect.label}之後，「${kind.changes}」才會改變`,
    kind.finish ? (flow.endedAt ? `${flow.endedAt} 結束` : kind.finish.step) : '過戶完成就結束',
  ];
  return STEPS.map((title, i) => {
    const done = i < at && !(flow.stopped && !([true, !!flow.counterpart, !!flow.signedAt, !!flow.effectiveAt, false][i]));
    const skipped = i === 1 && flow.way === 'direct';
    return { id: `step-${i + 1}`, title, note: notes[i], meta: skipped ? '跳過' : done ? '完成' : flow.stopped ? '不用做' : i === at ? '現在' : '還沒', tone: done ? 'done' : i === at ? 'current' : 'todo' };
  });
}

function flowPage(world: World, flow: Flow, run: Run, state?: string): PrototypeTemplateProps {
  const kind = KINDS[flow.kind];
  const asset = assetOf(world, flow.assetId);
  const href = flowHref(flow.id);
  const stage = stageOf(flow);
  const sections: DetailSection[] = [];
  if (stage === 'finding' && flow.kind !== 'agent') {
    const kindKey = flow.kind;
    sections.push({
      id: 'inquiries',
      title: '詢問',
      count: `${INQUIRIES[kindKey].length}`,
      block: {
        kind: 'items',
        items: INQUIRIES[kindKey].map((person) => ({
          id: person.name,
          title: person.name,
          note: person.note,
          meta: '',
          tone: 'todo',
          action: {
            label: '選這位',
            variant: 'secondary',
            dialog: { title: `選定${person.name}？`, description: `刊登會結束，並成立${kind.caseLabel}。`, confirm: '選定', cancel: RESULT_CANCEL },
            result: `已經選定${person.name}，${kind.caseLabel}成立。`,
            onConfirm: () => run((w) => chooseParty(w, flow.id, person.name)),
          },
        })),
      },
    });
  }
  sections.push({ id: 'steps', title: '進度', block: { kind: 'items', items: stepItems(world, flow) } });
  const terms: { label: string; value: string }[] =
    flow.kind === 'rent'
      ? [{ label: '單位', value: unitNames(world, flow) }, { label: '租期', value: `${flow.from} 到 ${flow.to}` }, { label: '月租金', value: money(flow.amount) }, { label: '押金', value: money(flow.deposit) }]
      : flow.kind === 'sell'
        ? [{ label: '範圍', value: '整件資產' }, { label: '售價', value: wan(flow.amount) }, { label: '預計過戶日', value: flow.from }]
        : [{ label: '單位', value: unitNames(world, flow) }, { label: '委託期間', value: `${flow.from} 到 ${flow.to}` }];
  sections.push({ id: 'terms', title: '內容', block: { kind: 'pairs', groups: [{ id: 'terms', pairs: terms }] } });
  if (isOpen(flow) && !asset?.transferredAt)
    sections.push({
      id: 'stop',
      title: `放棄${kind.label}`,
      block: {
        kind: 'confirm',
        lines: ['還沒生效之前可以放棄。放棄後，單位的狀態不變。', ...(flow.signedAt ? ['合約已經簽完，放棄前要先和對方談好。'] : [])],
        action: {
          label: `放棄${kind.label}`,
          variant: 'danger',
          dialog: { title: `放棄這一筆${kind.label}？`, description: '放棄後不能恢復，要重新安排。', confirm: `放棄${kind.label}`, cancel: RESULT_CANCEL },
          result: '已經放棄。',
          onConfirm: () => run((w) => stopFlow(w, flow.id)),
        },
      },
    });
  return {
    ...common(world),
    parent: { label: asset?.name ?? NAV_LABEL.properties, href: assetHref(flow.assetId) },
    title: flowTitle(world, flow),
    situations: situationsFor(href, DETAIL_SITUATIONS, state),
    detail: {
      state: state === 'loading' ? { kind: 'loading' } : state === 'error' ? failedState(href) : undefined,
      status: flowStatus(flow),
      context: asset ? `${asset.name}，${asset.address}` : undefined,
      lead: { ...flowLead(world, flow), link: { label: '回到這件資產', href: assetHref(flow.assetId) } },
      action: flowAction(world, flow, run),
      facts: [
        { label: '案件', value: flow.caseAt ? `${kind.caseLabel}，${flow.caseAt} 成立` : CASE_NOT_YET },
        { label: kind.party, value: flow.counterpart ?? (flow.requestedTo ? `${flow.requestedTo}（還沒接受）` : '還沒選定') },
        { label: '會改變', value: kind.subject },
        { label: '開始', value: flow.effectiveAt ?? `預計 ${flow.from}` },
      ],
      sections,
    },
  };
}

function missingPage(world: World): PrototypeTemplateProps {
  const back = { label: `回到${NAV_LABEL.properties}`, href: ASSET_FLOW_HREF };
  return { ...common(world), title: '找不到這一頁', pending: { title: '找不到這一頁', description: '重新整理後，剛才建立的假資料會消失。', back } };
}

/** 依網址選頁。path 是 asset-flow 後面的每一段。 */
export function assetFlowPage(world: World, path: readonly string[], state: string | undefined, run: Run): PrototypeTemplateProps {
  const [head, id, sub] = path;
  if (head === undefined) return listPage(state === 'long' ? LONG_WORLD : world, state);
  if (head === 'new' && path.length === 1) return newAssetPage(world, run, state);
  if (head === 'assets' && id) {
    const long = assetOf(LONG_WORLD, id);
    const from = long ? LONG_WORLD : world;
    const asset = long ?? assetOf(world, id);
    if (asset && sub === undefined) return assetPage(from, asset, run, state);
    if (asset && sub === 'arrange' && path.length === 3) return arrangePage(from, asset, run, state);
  }
  if (head === 'flows' && id && path.length === 2) {
    const long = flowOf(LONG_WORLD, id);
    const flow = long ?? flowOf(world, id);
    if (flow) return flowPage(long ? LONG_WORLD : world, flow, run, state);
  }
  return missingPage(world);
}

/** 使用者自己的資料（名稱、地址、金額、日期）與它們排在一起的字。用詞檢查不把這些當成介面的字（pages.ts 的 userData）。 */
export const ASSET_FLOW_USER_DATA: readonly string[] = [FIXTURE_WORLD, LONG_WORLD].flatMap((world) => [
  ME,
  ...world.assets.flatMap((a) => [a.name, a.address, `${a.name}，${a.address}`, `${a.holder}，${a.heldSince} 起`, ...a.units.map((u) => u.name), a.units.map((u) => u.name).join('、')]),
  ...world.selfUses.map((u) => `${u.from} 起`),
  ...world.flows.flatMap((f) => [flowTitle(world, f), unitNames(world, f), money(f.amount), money(f.deposit), `${f.from} 到 ${f.to}`, `${f.counterpart}，${f.from} 到 ${f.to}`, `${flowTitle(world, f).replace(/出租$/, '')}${flowStatus(f).label}`]),
]);
