// 所有權節點、謄本送件與文件核對（MIL-201，ADR-0026 決議 1、2、6 到 9，ADR-0028 決議 3、4）。
// 兩張組織表都只增不改（app_rw 只有 SELECT 與 INSERT）：狀態轉移與補件由定義者函式執行。
// 三個 registry 函式的政策說明（誰能呼叫、回什麼、為什麼）在 migration 0070_ownership 的註解與 Linear MIL-201 的留言。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { DefinerOnlyTable, OrgTableCase, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

/** 在目前組織建物件（待驗證錨點與 0000 單位），回傳錨點 ID。 */
async function seedAnchor(tx: OrgTx, orgId: string): Promise<string> {
  const anchorId = newUlid();
  const unitId = newUlid();
  await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '滲透測試地址']);
  await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [
    newUlid(),
    orgId,
    unitId,
    '滲透測試物件',
    '滲透測試地址',
  ]);
  return anchorId;
}

async function seedNode(tx: OrgTx, orgId: string): Promise<string> {
  const anchorId = await seedAnchor(tx, orgId);
  const id = newUlid();
  await tx.query('INSERT INTO org.ownership_nodes (id, org_id, anchor_id) VALUES ($1, $2, $3)', [id, orgId, anchorId]);
  return id;
}

const orgTables: Record<string, OrgTableCase> = {
  'org.ownership_nodes': {
    appendOnly: true,
    seed: seedNode,
  },
  'org.ownership_submissions': {
    appendOnly: true,
    async seed(tx, orgId) {
      const nodeId = await seedNode(tx, orgId);
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.ownership_submissions
           (id, org_id, node_id, seq, claimed_owner_name, acquired_at, city_code, town_code, section_code, building_no, sub_no,
            object_key, sha256, byte_size, content_type, file_name, uploaded_by)
         VALUES ($1, $2, $3, 1, '滲透測試所有權人', now(), 'A', '02', '0021', '00001', '000',
                 $4, repeat('a', 64), 1, 'application/pdf', 'penetration.pdf', $5)`,
        [id, orgId, nodeId, `org/${orgId}/transcripts/${id}.pdf`, newUlid()],
      );
      return id;
    },
  },
};

const registryTables: Record<string, RegistryTableCase> = {
  'registry.ownership_decisions': {
    purpose: '營運者每次核對的判定紀錄：兩項比對、判定人、時間與理由，只增不改。登錄的一方讀不到（MIL-201）',
  },
  'registry.verified_ownership_keys': {
    purpose:
      '已驗證的所有權節點的鍵。判定函式用它查「別的組織對同一個鍵是否已有已驗證的節點」，不穿過組織 RLS（MIL-201）。同一個鍵只能有一列，除非營運者決定並存（coexist_conflict_id，MIL-208），或共有人共用同一份所有權部（coexist_roster_id，MIL-225）',
  },
  'registry.ownership_conflicts': {
    purpose: '兩方都通過核對時的衝突個案：後來的一方與先前的一方的節點、鍵、營運者的決定。已決定的個案不再改（MIL-208）',
  },
  'registry.ownership_contacts': {
    purpose: '營運者個別聯絡衝突雙方的紀錄：對象、時間、管道、結果。只增不改，結果文字只存在這裡（MIL-208）',
  },
  'registry.ownership_rosters': {
    purpose: '所有權部標頭：共有的類型、謄本列印日期、列數與出自哪次核對。屬於物件（掛在錨點），全系統一份，只增不改（MIL-223）',
  },
  'registry.ownership_roster_rows': {
    purpose: '所有權部的列：登記次序、遮罩姓名、應有部分的分子與分母。遮罩姓名是個資，只給通過核對的所有權人與平台營運者。只增不改（MIL-223）',
  },
  'registry.holdings': {
    purpose:
      '物件的持有關係（#855 丁段，#416）：哪位所有權人持有哪件物件，出自所有權部的哪一列、哪個組織的哪個節點。只經 record_holding 寫入，任何讀取函式都不回組織或節點 ID，只回 is_mine。只增不改。有效的持有關係（沒有結束紀錄）同一列最多一個，同一個組織最多一個（MIL-225）。carried 為真代表所有權變更時從舊的所有權部帶過來的持有關係：留下來的共有人讀到最新核對過的遮罩名單，列印日期回 NULL，不回誰交的謄本（MIL-225 資料段二，ADR-0031 的 2026-11-29 補充）',
  },
  'registry.holding_endings': {
    purpose: '物件持有關係的結束紀錄：每筆持有關係至多一筆，由結束日與原因（節點失效、被新所有權部取代）組成。只增不改，沒有結束紀錄代表現在仍有效（#855 丁段）',
  },
  'registry.ownership_roster_drafts': {
    purpose: '兩項比對都相符但被衝突個案擋住時，營運者填的所有權部。不套用，個案決定後怎麼落地屬於 MIL-225。只增不改（MIL-223）',
  },
};

const PLATFORM_ONLY_ROSTER = '營運者專用，先確認 app.operator_id 是平台組織的成員且 app.org_id 是平台組織，組織成員與其他脈絡呼叫會被拒（MIL-223）';

const OPERATOR_ONLY = '營運者專用，先確認 app.operator_id 是平台組織的成員，組織成員與其他脈絡呼叫會被拒（MIL-201）';

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.submit_ownership_transcript': {
    probe: (tx, { anchorId }) =>
      tx.query(
        `SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, '探測', now() - interval '1 day', false, NULL, NULL, NULL, NULL, $5, repeat('a', 64), 1, 'application/pdf', 'probe.pdf')`,
        [anchorId, newUlid(), newUlid(), newUlid(), 'org/probe/probe.pdf'],
      ),
    reason: '以物件 ID 送出謄本，呼叫者組織沒有營運資料指向該物件就失敗，與物件不存在的錯誤相同（P0002）',
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。回傳結果代碼、呼叫者自己組織的節點與送件 ID、節點狀態。鍵有沒有與別的組織重複，函式不讀也不回。不含執業人員資料',
    },
  },
  'registry.decide_ownership_check': {
    probe: null,
    reason: OPERATOR_ONLY,
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用的寫入函式。判定人取自交易脈絡。回傳結果代碼與登錄方自己的節點與物件 ID，不含別的組織的任何資料。有衝突時只回 held，原因只記在營運者讀的項目。所有權部（MIL-223）只寫入，不回傳；被個案擋住時存成草稿，登錄方讀不到。加入為共有人（MIL-225）時回傳形狀與物件成立相同，先成立的一方的任何回應都不變。所有權變更（MIL-225 資料段二）確認後也是同一個形狀，只多 lapsed_count（失效的節點數）給呼叫端。失效的組織的鏈由函式暫時切換 app.org_id 寫入 operator.access 與 rental_right.revoke，通知用固定文字，不提到任何人，用完還原。留下來的共有人的組織沒有任何寫入。沒有第二道確認時什麼都不寫，回 needs_confirmation',
    },
  },
  'registry.ownership_review_item': {
    probe: null,
    reason: OPERATOR_ONLY,
    disclosure: {
      kind: 'none',
      reason: '營運者專用。回登錄方組織名稱與送件當下的鍵、段名，不含證號、統編、email、執業人員資料與所有權人姓名',
    },
  },
};

const rosterFunctions: Record<string, RegistryFunctionCase> = {
  'registry.get_ownership_roster': {
    probe: (tx, { unitId }) => tx.query('SELECT * FROM registry.get_ownership_roster($1)', [unitId]),
    reason:
      '以租賃單位 ID 讀所有權部。呼叫者組織必須有物件指向該單位，而且在合併鏈上有已核對的節點，否則回 0 列，與單位不存在逐位元相同。只有物件列（例如代管業者的營運資料）不夠。讀的是呼叫者自己有活的對應（帶過來的也算）的最新一份所有權部（MIL-225 資料段二）：所有權變更之後，留下來的共有人讀到最新核對過的名單，列印日期回 NULL（別人謄本的日期會讓他推知有人交了謄本），不回誰交的、何時交的。登記日期、原因發生日期、登記原因與「其他」的文字（MIL-237）只在這一列是呼叫者自己的、而且對應不是帶過來的時回值，其他列與帶過來的對應一律回 NULL，在 SQL 內處理，不靠畫面藏',
    disclosure: {
      kind: 'none',
      reason:
        '回共有的類型、列印日期、每一列的登記次序、遮罩姓名、應有部分與 is_mine，以及登記日期、原因發生日期、登記原因與「其他」的文字。後四項只給自己那一列：其他共有人的列回 NULL，規則 3 之後留下來的共有人（對應是帶過來的）連自己那一列也回 NULL，因為登記日期是別人取得的日期，登記原因（贈與、繼承、拍賣）是別人的私事。遮罩姓名是謄本上已遮罩的資料，仍視為個資：只給在這個物件上有已核對節點的組織。不回任何組織、節點、送件或營運者的 ID，也不回別的列有沒有對應到平台上的組織。申請中、核對中、驗證失敗、被個案擋住、已失效與代管業者都讀到空結果。不含證號、email、統編與執業人員資料',
    },
  },
  'registry.ownership_roster_for_item': {
    probe: null,
    reason: PLATFORM_ONLY_ROSTER,
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用。回審核項目對應的所有權部或草稿：類型、列印日期、每一列的遮罩姓名、應有部分與申請人那一列，以及每一列的登記日期、原因發生日期、登記原因與「其他」的文字（MIL-237，營運者本來就看得到整份謄本）。遮罩姓名是營運者自己照謄本填的。不回任何組織或節點的 ID',
    },
  },
};

const consentFunctions: Record<string, RegistryFunctionCase> = {
  'registry.check_co_owner_consent': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.check_co_owner_consent($1) AS r', [unitId]),
    reason:
      '送簽前檢查共有人的同意門檻（MIL-226，民法第 820 條第 1 項）。出面簽約的組織取自呼叫者的 app.org_id，不收組織參數，也不收同意書涵蓋的列。呼叫者在這個物件的存續錨點上沒有活的已核對節點，或物件還沒成立時，回 {"status":"not_applicable"}，與單位不存在逐位元相同。物件已成立、呼叫者是已核對的所有權人時，回最新所有權部算出的結果。只讀，不取鎖',
    disclosure: {
      kind: 'none',
      reason:
        '回 jsonb：status、共有的類型、出面簽約人的列號、是否達標、人數與應有部分的差距，以及候選的列（列號、遮罩姓名、應有部分）。遮罩姓名是呼叫者本來就讀得到的名單。不回任何組織、節點、錨點、租賃單位、送件或營運者的 ID，也不回其他列有沒有對應到平台上的組織：函式沒有讀其他列的對應，其他共有人在不在平台上，回應逐位元相同。不含證號、email、統編與執業人員資料',
    },
  },
  'registry.practice_co_owner_consent_met': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.practice_co_owner_consent_met($1, $2) AS r', [newUlid(), unitId]),
    reason:
      '業者主辦的包租與委託管理，送簽前檢查屋主那一邊的同意門檻（MIL-226）。呼叫者必須是申請的 practice_org_id，申請必須是已接受而且含這個租賃單位。任何一項不符都回 false，與未達門檻相同。屋主自己的持分沒達標時，函式進申請決定的屋主組織脈絡讀營運者核對通過的同意書涵蓋的列再還原脈絡（MIL-227 資料段二丙，所以是 VOLATILE），結果仍然只有布林。申請 ID 是不可猜的 ULID，探測用隨機的 ID 一律得到 false',
    disclosure: {
      kind: 'none',
      reason: '只回 true 或 false。不回差距、遮罩姓名、列號與任何組織、節點、申請或屋主的資料。業者得不到所有權部的內容',
    },
  },
};

// 契約上屋主那一方的姓名（#1286，migration 0460，ADR-0093 決議 16）
const ownerNameFunctions: Record<string, RegistryFunctionCase> = {
  'registry.unit_owner_names': {
    probe: async (tx, { unitId }) => (await tx.query('SELECT owner_name FROM registry.unit_owner_names($1)', [unitId])).rows,
    reason:
      '以租賃單位 ID 讀契約上屋主那一方的姓名。呼叫者組織在這個單位的存續錨點有活的已核對節點（屋主自己），或對這個單位有有效的申請（業者，request_valid_for_unit、sublet_request_valid），才回列；其他情況（別的組織、不存在的單位、申請無效、節點待核對或已失效、物件還沒成立）一律零列，逐位元相同。營運者脈絡 42501，只有 party 脈絡零列。函式暫時把 app.org_id 換成屋主組織讀節點與目前的送件，讀完換回（VOLATILE）',
    disclosure: {
      kind: 'none',
      reason:
        '每個屋主組織回一列：已核對節點的目前送件裡，屋主主張的姓名（法人是名稱）。這是契約當事人基本資料要寫的姓名（名稱），只給屋主自己與對這個單位有有效申請的業者。不回謄本的遮罩姓名、節點、送件與屋主組織的 ID、信託資料與其他共有人。不含證號、email、統編與執業人員資料',
    },
  },
};

const PLATFORM_ONLY =
  '營運者專用，先確認 app.operator_id 是平台組織的成員且 app.org_id 是平台組織，組織成員與其他脈絡呼叫會被拒（MIL-208）';

const conflictFunctions: Record<string, RegistryFunctionCase> = {
  'registry.precheck_ownership_conflict': {
    probe: null,
    reason: PLATFORM_ONLY,
    disclosure: {
      kind: 'none',
      reason: '營運者專用。只回 held 或 clear，不含任何組織的資料。偵測在平台脈絡完成，所以後來的一方的組織不會多一筆存取事件。有所有權部時（MIL-223）建立個案後存成草稿，不回傳',
    },
  },
  'registry.preview_ownership_outcome': {
    probe: null,
    reason: PLATFORM_ONLY,
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用的唯讀預覽（MIL-225）。回 jsonb：結果的種類 outcome（establish、join、ownership_change、conflict、held、failed、resolved），項目不存在時回 NULL。結果是 ownership_change 時多回 lapsing_org_count 與 active_case_count 兩個總數。算案件數時暫時切換 app.org_id 逐一讀失效組織的案件，用完還原。只回總數，不回任何組織、案件、節點、物件或所有權部的內容。在平台脈絡呼叫，不進登錄方的組織，所以任何組織的鏈都沒有存取事件。不寫任何表',
    },
  },
  'registry.ownership_conflict_detail': {
    probe: null,
    reason: PLATFORM_ONLY,
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用。回雙方的組織名稱與 ID、節點與送件 ID、遮罩的登記名義人、鍵與聯絡紀錄。MIL-225 資料段三多回開啟原因、別的組織已驗證的節點數、其中沒有對應的節點數，與先前一方的存續錨點上最新的所有權部（每一列只有遮罩姓名、應有部分與對應狀態 live、lapsed 或沒有，不含任何組織或節點的 ID）。不含主張的所有權人、信託資料、檔案 key 與 SHA-256，不讀組織表',
    },
  },
  'registry.preview_ownership_conflict': {
    probe: null,
    reason: PLATFORM_ONLY,
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用的唯讀預覽（MIL-225 資料段三）。回 jsonb：決定、個案狀態、能不能做與不能做的錯誤碼、資料動作的種類、是否需要第二道確認，以及失效的節點數 lapsing_org_count 與進行中的案件總數 active_case_count 兩個總數。算案件數時暫時切換 app.org_id 逐一讀失效組織的案件（依節點 ID 排序），用完還原。只回總數，不回任何組織、案件、節點、物件或所有權部的內容。在平台脈絡呼叫，不進登錄方的組織，所以任何組織的鏈都沒有存取事件。不寫任何表',
    },
  },
  'registry.record_ownership_contact': {
    probe: null,
    reason: PLATFORM_ONLY,
    disclosure: {
      kind: 'none',
      reason: '營運者專用的寫入函式。記錄人取自交易脈絡。回結果代碼與聯絡編號。平台鏈的事件不放結果文字',
    },
  },
  'registry.decide_ownership_conflict': {
    probe: null,
    reason: OPERATOR_ONLY,
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用的寫入函式，在後來的一方的 operator 脈絡內執行。回決定（或不能做的錯誤碼）、失效的組織進行中的案件總數與失效的節點數。MIL-225 資料段三：後來的成立可能讓多個組織失效，逐一切換 app.org_id（依節點 ID 排序，每圈還原）寫固定文字的通知與稽核事件，不提到任何人。留下來的一方沒有任何寫入。平台鏈的決定事件只記決定與失效的節點數，不記組織名稱',
    },
  },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.ownership_decisions': {
    reason: '判定紀錄（MIL-201）。只經 registry.decide_ownership_check 寫入，觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限',
  },
  'registry.verified_ownership_keys': {
    reason: '已驗證節點的鍵（MIL-201）。只經 registry.decide_ownership_check 與 decide_ownership_conflict 寫入與讀取，app_rw 沒有任何權限',
  },
  'registry.ownership_conflicts': {
    reason: '衝突個案（MIL-208）。只經 precheck_ownership_conflict、decide_ownership_check、decide_ownership_conflict 寫入，經 ownership_conflict_detail 讀取，app_rw 沒有任何權限',
  },
  'registry.ownership_contacts': {
    reason: '聯絡紀錄（MIL-208）。只經 record_ownership_contact 寫入，經 ownership_conflict_detail 讀取，觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限',
  },
  'registry.ownership_rosters': {
    reason:
      '所有權部標頭（MIL-223）。只經 decide_ownership_check 內部呼叫的 record_ownership_roster 寫入，經 get_ownership_roster 與 ownership_roster_for_item 讀取；registry.case_co_owned 只讀最新一份的列數，回是或否（#1378）。觸發器擋 UPDATE、DELETE、TRUNCATE，延遲的約束觸發器檢查列數、類型與合計，app_rw 沒有任何權限',
  },
  'registry.ownership_roster_rows': {
    reason:
      '所有權部的列（MIL-223）。寫入與讀取的路徑同標頭。分數與遮罩姓名有 CHECK，登記日期、原因發生日期、登記原因與「其他」的文字（MIL-237）也有 CHECK（日期下限、原因在選單內、文字只在原因是「其他」時才能填而且不含證號），觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限',
  },
  'registry.holdings': {
    reason:
      '物件的持有關係（#855 丁段）。只經 record_holding 寫入，呼叫者是 record_ownership_roster、decide_ownership_check 的加入共有人路徑與 decide_ownership_conflict 的決定路徑（MIL-225）。讀取函式只用它算 is_mine，不回組織與節點 ID。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限',
  },
  'registry.holding_endings': {
    reason:
      '物件持有關係的結束紀錄（#855 丁段）。只經 record_holding（被新所有權部取代）與已驗證的鍵被刪掉時的觸發器寫入。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限',
  },
  'registry.ownership_roster_drafts': {
    reason:
      '所有權部草稿（MIL-223）。只經 precheck_ownership_conflict 與 decide_ownership_check 寫入，經 ownership_roster_for_item 讀取（營運者），決定個案時由 decide_ownership_conflict 與 analyze_ownership_conflict 讀取（MIL-225）。被擋住的組織自己讀不到，app_rw 沒有任何權限',
  },
};

export const ownershipRls: RlsRegistration = {
  orgTables,
  registryTables,
  registryFunctions: { ...registryFunctions, ...conflictFunctions, ...rosterFunctions, ...consentFunctions, ...ownerNameFunctions },
  definerOnlyTables,
};
