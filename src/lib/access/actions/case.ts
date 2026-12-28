// 案件本身的動作：讀租期與狀態、案件清單、案件成員管理。
import { ALL_ROLES, ALL_STATES, OPEN, WRITE_ROLES, type ActionRule } from './rules';

export const caseActions = {
  // 讀租期與狀態：所有成員，含轉租案件的所有權人（P0-09 AC5）。
  'case.read_summary': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: {
      lease_self_managed: ALL_ROLES,
      master_lease: ALL_ROLES,
      lease_managed: ALL_ROLES,
      sublease: ALL_ROLES,
      management: ALL_ROLES,
    },
    relations: {
      lease_self_managed: ['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker'],
      master_lease: ['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker'],
      lease_managed: ['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker'],
      sublease: ['lessor', 'owner', 'lessee', 'co_lessee', 'practitioner', 'broker'],
      management: ['mandator', 'mandatary', 'practitioner'],
    },
    onBehalfScope: null,
  },
  // 案件成員管理：共同承租人、簽章人員、經紀業者的指派，承租人 email 更新（ADR-0023 決議 5）。
  'case_member.manage': {
    scope: 'case',
    effect: 'write',
    states: OPEN,
    hostRoles: {
      lease_self_managed: WRITE_ROLES,
      master_lease: WRITE_ROLES,
      lease_managed: WRITE_ROLES,
      sublease: WRITE_ROLES,
      management: WRITE_ROLES,
    },
    relations: {},
    onBehalfScope: null,
  },
  // 記錄系統外結算並結案（MIL-243）：結算中的租賃、包租、轉租案件，主辦組織的 admin、staff。承租人與別的組織都不能。
  // 代管租賃案件加一條（MIL-246）：屋主（lessor 關係）在委託無效之後也能結案，給業者不再處理的案件用。
  // 動作表只管關係與狀態。「委託已無效」的條件在資料函式內判定（`recordSettlement` 的 `path`），因為屋主的交易在檢查權限時
  // 還沒有組織脈絡，`registry.on_behalf_mandate` 在那時回零列，把它放進 decideAccess 會讓委託有效時也被當成無效（失敗方向是放行）。
  // 其他變體的 relations 不列：包租與轉租案件的 lessor 不是屋主，不能結案。onBehalfScope 是 null：
  // 委託終止後的結算中案件仍要能結案。hostRoles 含委託管理，只為了讓 route 能回 not_applicable（409）。委託管理沒有結算中，states 永遠不放行。
  'case.close': {
    scope: 'case',
    effect: 'write',
    states: ['settling'],
    hostRoles: {
      lease_self_managed: WRITE_ROLES,
      master_lease: WRITE_ROLES,
      lease_managed: WRITE_ROLES,
      sublease: WRITE_ROLES,
      management: WRITE_ROLES,
    },
    relations: { lease_managed: ['lessor'] },
    onBehalfScope: null,
  },
  // 結束此案件（MIL-246，ADR-0024 修訂）：委託已無效的代管租賃案件，在生效中或退租中結案。
  // 代管租賃案件只有主辦組織的 admin，而且只在沒有屋主能接手時（代辦帳號）：委託結束後案件由屋主經手，屋主照自管走退租、結算與結案（#1594，ADR-0124）。
  // 包租案件（MIL-257）：只有屋主（lessor）能結束，主辦組織的角色不列。包租業者走正流程（退租、點交、結算、結案），不需要這個出口。
  // 條件（租期已過、沒有進行中的轉租、案件有來源申請）在資料函式 `releaseCase` 判定，載入旗標共用同一個函式 `masterLeaseReleasable`。
  // 租賃自管、轉租與委託管理案件沒有列，不允許。
  // 「委託已無效」的條件在資料函式 `releaseCase` 判定，理由同 case.close。
  // states 是整個動作共用，所以多了結算中（包租案件進結算後，屋主要有出口）。代管租賃案件在結算中仍不能結束：
  // 資料函式回 `wrong_state`，route 回應與以前相同（409）。
  // 它在 ENDING_ACTIONS_WITHOUT_SUCCESSOR：委託無效後業者的寫入全擋，沒有屋主能接手時才例外。
  'case.release': {
    scope: 'case',
    effect: 'write',
    states: ['active', 'move_out', 'settling'],
    hostRoles: { lease_managed: ['admin'] },
    relations: { master_lease: ['lessor'] },
    onBehalfScope: null,
  },
  // 讀系統外結算紀錄與下載證明檔（MIL-243）：只有主辦組織的成員。屋主與承租人只看到案件已結案。
  // 紀錄在結案時寫入，所以任何狀態都能讀。viewer 能讀，與讀帳務相同。
  'case.read_settlement': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: {
      lease_self_managed: ALL_ROLES,
      master_lease: ALL_ROLES,
      lease_managed: ALL_ROLES,
      sublease: ALL_ROLES,
    },
    relations: {},
    onBehalfScope: null,
  },
  // 案件清單（MIL-115）：列出目前組織主辦的案件，加上自己是成員的別組織案件。所有角色可讀。
  // 清單內每一列能看到什麼，由 RLS 的成員讀取政策決定；進入單一案件另走 case.read_summary。
  'case.list': { scope: 'org', effect: 'read', orgRoles: ALL_ROLES },
  // 經手過的案件的紀錄（#1593，ADR-0122 決議 4）：以前經手、今天不再經手的組織，讀迄日那一刻的紀錄、清單與檔案。所有角色可讀，和 case.list 相同。
  // 是組織層動作：前一手讀不到案件本身，沒有案件事實可查。是不是經手過、讀到哪一刻，由資料庫函式 org.handled_case_record 判定。
  'case.read_handed_over': { scope: 'org', effect: 'read', orgRoles: ALL_ROLES },
  // 放棄案件（MIL-253、#855）：草稿與簽署中的案件，主辦組織的 admin、staff。
  // 沒有案件關係：屋主、承租人與別的組織都不能。簽署中的條件（沒有文件在簽）由 `abandonBlocker` 判定。
  // 不是代操作（onBehalfScope 是 null）。它在 ENDING_ACTIONS_WITHOUT_SUCCESSOR：委託無效而且沒有屋主能接手時，業者才得放棄。
  'case.abandon': {
    scope: 'case',
    effect: 'write',
    states: ['draft', 'signing'],
    hostRoles: {
      lease_self_managed: WRITE_ROLES,
      master_lease: WRITE_ROLES,
      lease_managed: WRITE_ROLES,
      sublease: WRITE_ROLES,
      management: WRITE_ROLES,
    },
    relations: {},
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
