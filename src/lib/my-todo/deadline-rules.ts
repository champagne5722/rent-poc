// 「我的待辦」的期限規則表（#841）。資料與純函式，不碰資料庫與畫面。
// 依據：docs/research/my-todo-legal-deadlines.md。有條文依據的列（origin: 'statutory'）必須附 legalBasis；
// 法律沒有規定的預設值（origin: 'org-default'）由組織設定，沒有條文依據欄位，標籤不得寫成「法定」。
// 條文依據的正本：docs/research/my-todo-legal-deadlines.md 與 docs/research/asset-mgmt-platform/legal-sources/ 的公告轉錄檔。條文有修正時改那兩處，再改這張表。
// 法律判斷依 docs/agents/practices.md「法律題」（#620）：有明文的列照條文並附依據，不標「待法務確認」；
// 法律沒有明文的列由主控選最不會違法的做法定案，rationale 寫明「法律沒有明文」的情形與理由。

export type RuleKey =
  // 有條文依據
  | 'review-period'
  | 'collected-funds-handover'
  | 'sublease-notify-lessor'
  | 'provide-info-to-authority'
  | 'terminate-for-cause-by-lessor'
  | 'terminate-for-rebuilding'
  | 'terminate-for-cause-by-tenant'
  | 'terminate-at-will'
  | 'notify-subtenant-on-master-lease-end'
  | 'rent-arrears-termination-threshold'
  | 'non-renewal-notice'
  | 'handover-settlement'
  | 'deposit-return'
  | 'repair-demand'
  // 組織預設值
  | 'rent-demand-period'
  | 'rent-grace'
  | 'lease-expiring'
  | 'deposit-settlement-internal'
  | 'signing-pending'
  | 'move-in-handover'
  | 'repair-respond'
  | 'repair-schedule'
  | 'handover-demand-period';

export type PeriodUnit = 'day' | 'month';

/** 期限的形式。none = 沒有可排序的截止日（法律只寫「即」「相當期限」、時點，或只是門檻條件）。 */
export type DeadlineSpec =
  | { kind: 'period'; value: number; unit: PeriodUnit; bound: 'exact' | 'min' | 'max' }
  | { kind: 'none' };

interface RuleBase {
  key: RuleKey;
  /** 畫面用的待辦名稱。 */
  label: string;
  /** 起算點，文字說明。 */
  startPoint: string;
  /** 待辦進不進預設清單。false = 組織得選配。 */
  defaultOnList: boolean;
  /** 進「期限將到」的窗口（剩餘天數 ≤ 此值）。沒設時用排序函式的預設值。 */
  soonWindowDays?: number;
  note?: string;
}

export interface StatutoryRule extends RuleBase {
  origin: 'statutory';
  /** 畫面用的來源標籤。 */
  originLabel: '依法規';
  deadline: DeadlineSpec;
  /** 條文依據，至少一條。 */
  legalBasis: readonly string[];
}

export interface OrgDefaultRule extends RuleBase {
  origin: 'org-default';
  /** 畫面用的來源標籤。不得含「法定」。 */
  originLabel: '組織預設';
  configurableByOrg: true;
  /** 預設天數，組織得覆寫。 */
  defaultDays: number;
  deadline: DeadlineSpec;
  /** 預設值的理由（非法規）。 */
  rationale: string;
}

export type DeadlineRule = StatutoryRule | OrgDefaultRule;

const period = (value: number, unit: PeriodUnit, bound: 'exact' | 'min' | 'max'): DeadlineSpec => ({
  kind: 'period',
  value,
  unit,
  bound,
});
const NONE: DeadlineSpec = { kind: 'none' };

function statutory(r: Omit<StatutoryRule, 'origin' | 'originLabel'>): StatutoryRule {
  return { origin: 'statutory', originLabel: '依法規', ...r };
}
function orgDefault(
  r: Omit<OrgDefaultRule, 'origin' | 'originLabel' | 'configurableByOrg' | 'deadline'>,
): OrgDefaultRule {
  return {
    origin: 'org-default',
    originLabel: '組織預設',
    configurableByOrg: true,
    deadline: period(r.defaultDays, 'day', 'exact'),
    ...r,
  };
}

export const DEADLINE_RULES: readonly DeadlineRule[] = [
  // A. 有條文依據（調研 A 表 #1 到 #14）
  statutory({
    key: 'review-period',
    label: '簽約前審閱期',
    startPoint: '契約全文交付日；可簽日是交付日加 4 日',
    defaultOnList: true,
    deadline: period(3, 'day', 'min'),
    legalBasis: [
      '租賃、轉租、委託管理三份定型化契約公告應記載事項第 1 點',
      '消費者保護法第 11-1 條',
      '民法第 120 條第 2 項',
    ],
    note: '用曆日，始日不算入；包租公告沒有這一點',
  }),
  statutory({
    key: 'collected-funds-handover',
    label: '代收租金或押金交付委託人',
    startPoint: '代收之日',
    defaultOnList: true,
    deadline: period(30, 'day', 'max'),
    legalBasis: ['委託管理定型化契約公告第 9 點第 1 項第 7 款'],
    note: '交付的期限照契約約定，最長 30 日',
  }),
  statutory({
    key: 'sublease-notify-lessor',
    label: '轉租簽約後書面通知出租人',
    startPoint: '簽訂轉租契約書',
    defaultOnList: true,
    deadline: period(30, 'day', 'exact'),
    legalBasis: ['租賃住宅市場發展及管理條例第 29 條第 3 項', '包租契約公告第 11 點第 4 款'],
  }),
  statutory({
    key: 'provide-info-to-authority',
    label: '向主管機關提供契約資訊',
    startPoint: '訂定契約',
    defaultOnList: false,
    deadline: period(30, 'day', 'exact'),
    legalBasis: ['租賃住宅市場發展及管理條例第 34 條', '資訊提供辦法第 4 條'],
    note: '業者義務、平台不承擔；不進預設待辦，列為組織可選的提醒',
  }),
  statutory({
    key: 'terminate-for-cause-by-lessor',
    label: '出租人依事由提前終止：書面通知並附事證',
    startPoint: '發出終止通知',
    defaultOnList: true,
    deadline: period(30, 'day', 'exact'),
    legalBasis: ['租賃住宅市場發展及管理條例第 10 條', '租賃公告第 17 點', '轉租公告第 17 點'],
  }),
  statutory({
    key: 'terminate-for-rebuilding',
    label: '出租人因重新建築收回：書面通知並附事證',
    startPoint: '發出終止通知',
    defaultOnList: true,
    deadline: period(3, 'month', 'exact'),
    legalBasis: ['租賃住宅市場發展及管理條例第 10 條第 2 項', '施行細則第 2 條'],
  }),
  statutory({
    key: 'terminate-for-cause-by-tenant',
    label: '承租人依事由提前終止：書面通知並附事證',
    startPoint: '發出終止通知',
    defaultOnList: true,
    deadline: period(30, 'day', 'exact'),
    legalBasis: ['租賃住宅市場發展及管理條例第 11 條', '施行細則第 3 條', '租賃公告第 18 點'],
  }),
  statutory({
    key: 'terminate-at-will',
    label: '契約勾選得任意終止時的終止通知',
    startPoint: '發出終止通知',
    defaultOnList: true,
    deadline: period(1, 'month', 'min'),
    legalBasis: ['租賃公告第 14 點', '轉租公告第 14 點', '包租公告第 13 點'],
    note: '只在契約勾選時適用；未先期通知的賠償不得逾 1 個月租金',
  }),
  statutory({
    key: 'notify-subtenant-on-master-lease-end',
    label: '包租終止後通知次承租人終止轉租',
    startPoint: '包租業知悉終止之次日',
    defaultOnList: true,
    deadline: period(5, 'day', 'exact'),
    legalBasis: ['租賃住宅市場發展及管理條例第 30 條第 1 項', '轉租公告第 19 點', '包租公告第 18 點'],
  }),
  statutory({
    key: 'rent-arrears-termination-threshold',
    label: '欠租達可催告終止的門檻',
    startPoint: '累計欠租達 2 個月，再發催告',
    defaultOnList: true,
    deadline: NONE,
    legalBasis: ['租賃住宅市場發展及管理條例第 10 條', '轉租公告第 17 點第 2 款'],
    note: '門檻是 2 個月租金，是條件不是截止日；催告的給付期限法律只寫「相當期限」，用 rent-demand-period',
  }),
  statutory({
    key: 'non-renewal-notice',
    label: '租期屆滿，承租人未返還時明示不續',
    startPoint: '租期屆滿日',
    defaultOnList: true,
    deadline: NONE,
    legalBasis: ['民法第 450、451 條', '租賃公告第 15 點第 3 項', '轉租公告第 15 點第 3 項', '包租公告第 14 點第 3 項'],
    note: '法律只寫「即」，沒有日數',
  }),
  statutory({
    key: 'handover-settlement',
    label: '屆滿或終止後結算費用並會同點交',
    startPoint: '租期屆滿或契約終止',
    defaultOnList: true,
    deadline: NONE,
    legalBasis: ['租賃住宅市場發展及管理條例第 12 條', '轉租公告第 15 點', '包租公告第 14 點', '委託管理公告第 10 點'],
    note: '法律只寫「即」，沒有日數',
  }),
  statutory({
    key: 'deposit-return',
    label: '返還押金或抵充後的賸餘押金',
    startPoint: '點交完成、債務清償',
    defaultOnList: true,
    deadline: NONE,
    legalBasis: [
      '租賃住宅市場發展及管理條例第 7 條第 2 項',
      '租賃公告第 5 點第 2 項',
      '委託管理公告第 9 點第 1 項第 3 款',
    ],
    note: '法律只寫時點，沒有日數；內部期限是 deposit-settlement-internal',
  }),
  statutory({
    key: 'repair-demand',
    label: '出租人應修而不修：承租人催告',
    startPoint: '承租人催告',
    defaultOnList: true,
    deadline: NONE,
    legalBasis: ['民法第 429、430 條', '租賃住宅市場發展及管理條例第 8 條', '租賃公告第 9 點'],
    note: '法律只寫「相當期限」，沒有日數',
  }),

  // B. 組織預設值（調研 B 表 N-1 到 N-8）。全部可由組織改，畫面不得標成「法定」。
  orgDefault({
    key: 'rent-demand-period',
    label: '欠租催告的給付期限',
    startPoint: '發出催告',
    defaultOnList: true,
    defaultDays: 7,
    rationale: '法律只寫「相當期限」',
  }),
  orgDefault({
    key: 'rent-grace',
    label: '租金逾期',
    startPoint: '約定付款日加寬限天數',
    defaultOnList: true,
    defaultDays: 3,
    // 詞義見 GLOSSARY「寬限天數」
    rationale: '法律沒有寬限；寬限天數由組織設定',
  }),
  orgDefault({
    key: 'lease-expiring',
    label: '租約將到期',
    startPoint: '租期屆滿日',
    defaultOnList: true,
    defaultDays: 60,
    soonWindowDays: 60,
    rationale: '法律沒有到期提醒；60 日是留給 30 日終止通知期之前決定續或不續',
    note: '不得改變案件狀態',
  }),
  orgDefault({
    key: 'deposit-settlement-internal',
    label: '押金結算',
    startPoint: '點交完成日（含催告視為完成）',
    defaultOnList: true,
    defaultDays: 7,
    rationale: '法律只寫返還時點，沒有日數',
  }),
  orgDefault({
    key: 'signing-pending',
    label: '簽署',
    startPoint: '簽署任務建立日',
    defaultOnList: true,
    defaultDays: 7,
    rationale: '法律沒有簽署期限；審閱期只決定最早可簽日',
  }),
  orgDefault({
    key: 'move-in-handover',
    label: '入住點交',
    startPoint: '契約租期起日',
    defaultOnList: true,
    defaultDays: 0,
    rationale: '以契約租期起日為準，是契約約定',
  }),
  orgDefault({
    key: 'repair-respond',
    label: '修繕回應',
    startPoint: '報修日',
    defaultOnList: true,
    defaultDays: 3,
    rationale: '只作待辦排序用，不得出現在對承租人的文件',
  }),
  orgDefault({
    key: 'repair-schedule',
    label: '修繕排定',
    startPoint: '報修日',
    defaultOnList: true,
    defaultDays: 7,
    rationale: '只作待辦排序用，不得出現在對承租人的文件',
  }),
  orgDefault({
    key: 'handover-demand-period',
    label: '催告對方會同點交',
    startPoint: '發出催告',
    defaultOnList: true,
    defaultDays: 7,
    rationale: '法律只寫「相當期限」；平台只記錄，不判定效果',
  }),
];

const BY_KEY: ReadonlyMap<RuleKey, DeadlineRule> = new Map(DEADLINE_RULES.map((r) => [r.key, r]));

export function getRule(key: RuleKey): DeadlineRule {
  const r = BY_KEY.get(key);
  if (!r) throw new Error(`未知的待辦規則：${String(key)}`);
  return r;
}

/** 這條規則有可排序的截止日。沒有日數的法定義務與門檻條件回傳 false。 */
export function hasDeadline(rule: DeadlineRule): boolean {
  return rule.deadline.kind === 'period';
}

/** 沒有日數的 4 種法定義務：只進「輪到我」。 */
export const NO_DAYS_STATUTORY_KEYS: readonly RuleKey[] = [
  'non-renewal-notice',
  'handover-settlement',
  'deposit-return',
  'repair-demand',
];

/** 組織對預設值的覆寫。只有非法定的列可以覆寫。 */
export type OrgDayOverrides = Partial<Record<RuleKey, number>>;

/** 非法定規則的有效天數：組織設定優先，沒有則用預設。法定列回傳 null（天數不得由組織改）。 */
export function effectiveDefaultDays(rule: DeadlineRule, overrides: OrgDayOverrides = {}): number | null {
  if (rule.origin !== 'org-default') return null;
  const o = overrides[rule.key];
  if (o === undefined) return rule.defaultDays;
  if (!Number.isInteger(o) || o < 0) throw new Error(`組織設定的天數必須是非負整數：${rule.key}=${o}`);
  return o;
}
