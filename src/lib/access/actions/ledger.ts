// 帳務與屋主報表的動作：讀帳務、屋主報表、入帳確認、逾期提醒、押金分錄。
import { ALL_ROLES, ALL_STATES, OPEN, OPERATING, WRITE_ROLES, type ActionRule } from './rules';

export const ledgerActions = {
  // 讀帳務：不含經紀業者、簽章人員、所有權人。
  'ledger.read': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: { lease_self_managed: ALL_ROLES, master_lease: ALL_ROLES, lease_managed: ALL_ROLES, sublease: ALL_ROLES },
    relations: {
      lease_self_managed: ['lessor', 'lessee', 'co_lessee'],
      master_lease: ['lessor', 'lessee', 'co_lessee'],
      lease_managed: ['lessor', 'lessee', 'co_lessee'],
      sublease: ['lessor', 'lessee', 'co_lessee'],
    },
    onBehalfScope: null,
  },
  // 讀屋主報表：自己的、自己產出的。轉租案件的包租業者否，所有權人也否（MIL-211 資料段二甲：屋主在轉租案件只讀得到租期與狀態，
  // 轉租的帳務是包租業者與次承租人之間的約定）。物件層級的歸屬過濾由 authorize() 查詢。
  'report.read_owner': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: { lease_self_managed: ALL_ROLES, master_lease: ALL_ROLES, lease_managed: ALL_ROLES },
    relations: {
      lease_self_managed: ['lessor'],
      master_lease: ['lessor'],
      lease_managed: ['lessor'],
    },
    onBehalfScope: null,
  },
  // 登錄入帳確認：代管業者限委託範圍收租。
  'ledger.record_payment': {
    scope: 'case',
    effect: 'write',
    states: OPERATING,
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: 'rent_collection',
  },
  // 提前終止後取消應收期別（R14，ADR-0050 決議 5，#1037）：終止日之後的期別改 cancelled，取消不能復原，
  // 所以只在結算中做（取消退租只在退租中）。與登錄入帳同一批人：自管與轉租是出租人，代管業者限委託範圍收租。
  // 屋主（代管租賃與包租案件的 lessor，#1784）：結算與「結束此案件」遇到待取消的期別一律擋下，所以業者不能取消的時候屋主必須能取消。
  // 動作表只列關係；條件（業者的委託範圍不含收租、委託已失效，或包租案件屋主有結束的出口）在案件所在的組織內判定，
  // 寫在 src/lib/case-ledger/cancel-authority.ts，理由同 case.close：授權當下屋主的交易還沒有組織脈絡。
  // 租賃自管與轉租的 lessor 關係通過動作表也不放行（route 只認主辦組織的路徑），和以前相同。
  'ledger.cancel_periods': {
    scope: 'case',
    effect: 'write',
    states: OPERATING,
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], sublease: ['lessor'], lease_managed: ['lessor'], master_lease: ['lessor'] },
    onBehalfScope: 'rent_collection',
  },
  // 代使用代辦帳號的屋主取消應收期別（#1784）：依規則輪到屋主取消，而屋主沒有人能登入時，由業者的管理員代為取消，否則案件結不了。
  // 只有代管租賃的管理員，和「結束此案件」的主辦組織角色相同。不是 ADR-0023 決議 7 的代操作：不靠委託範圍，所以 onBehalfScope 是 null；
  // 委託失效之後也要能做，所以在 MANDATE_FREEZE_EXEMPT_ACTIONS。
  // 條件（現在輪到屋主取消、出租人全部使用代辦帳號）在案件的組織內判定，寫在 src/lib/case-ledger/cancel-authority.ts。
  // 通過這個動作不等於能取消：呼叫端必須再問 periodCancellers，屋主能登入時一律不放行。
  'ledger.cancel_periods_for_owner': {
    scope: 'case',
    effect: 'write',
    states: ['move_out', 'settling'],
    hostRoles: { lease_managed: ['admin'] },
    relations: {},
    onBehalfScope: null,
  },
  // 逾期提醒（MIL-42 手動按鈕）：ADR-0023 決議 7 列為收租範圍的代操作，P0-09 表沒有這一列。
  'ledger.send_overdue_reminder': {
    scope: 'case',
    effect: 'write',
    states: OPERATING,
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: 'rent_collection',
  },
  // 登錄押金分錄：代管業者限委託範圍押金管理（P0-09 AC4）。
  'ledger.record_deposit': {
    scope: 'case',
    effect: 'write',
    states: OPERATING,
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: 'deposit_management',
  },
  // 案件的帳務設定（MIL-123）：匯款識別與預設收款帳戶。草稿案件就能設，結案後唯讀。
  // 不列入代操作：代操作正好是 ADR-0023 決議 7 的六個動作。設定匯款識別是代管業者自己的作業，不代屋主收租。
  'ledger.configure_case': {
    scope: 'case',
    effect: 'write',
    states: OPEN,
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: null,
  },
  // 讀案件的帳務設定（MIL-123）：押金台帳、應收期別、匯款識別、預設帳戶、社宅旗標修改紀錄。
  // 比 ledger.read 窄：承租人端不顯示應收期別與逾期，匯款識別是付款人個資。
  'ledger.read_case_setup': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: { lease_self_managed: ALL_ROLES, master_lease: ALL_ROLES, lease_managed: ALL_ROLES, sublease: ALL_ROLES },
    relations: { lease_self_managed: ['lessor'], master_lease: ['lessor'], lease_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: null,
  },
  // 修改社宅代管旗標（ADR-0050 決議 10）：租賃代管與轉租案件的主辦組織。租賃自管與包租案件沒有代管業者，旗標不適用。
  'case.set_social_housing': {
    scope: 'case',
    effect: 'write',
    states: OPEN,
    hostRoles: { lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: {},
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
