import { appendAudit } from '@/lib/audit';
import { preparePayeeCopy } from './payee-account';
import type { ContractType } from '@/lib/labels';
import { newUlid, shortUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type {
  Contract,
  ContractEvent,
  ContractEventActor,
  ContractEventType,
  ContractFields,
  ContractRelationRef,
  ContractRelations,
  ContractStatus,
  SignatureField,
} from '@/lib/types';
import { refreshOwnerName } from './owner-name';
import { fieldsForCopy } from './tenant-email';

// 合約與合約歷程的 repository（MIL-83）。形狀照 src/lib/properties/repository.ts：
// - 第一個參數是 withTx 給的 tx，型別 OrgTx。不傳 org_id：INSERT 取交易的 app.org_id，查詢靠 RLS 篩選。
//   別的組織的合約和不存在的合約沒有差別。
// - ID 由這裡用 newUlid() 產生。
// - 建立、複製、刪除在同一個交易寫稽核事件（appendAudit）。任何一步失敗，整筆回滾。
// - fields 與 signature_fields 是 jsonb，讀出來就是物件。

interface ContractRow {
  id: string;
  property_id: string | null;
  contract_type: ContractType;
  status: ContractStatus;
  fields: ContractFields;
  signature_fields: SignatureField[];
  declined_reason: string | null;
  derived_from: string | null;
  // date 欄位在 SQL 轉成 YYYY-MM-DD 字串：pg 會把 date 讀成本機時區的 Date，日期會差一天
  review_delivered_on: string | null;
  review_delivered_at: Date | null;
  changed_after_delivery_on: string | null;
  /** NULL 是「還沒選」（0440，#1137）。 */
  signing_method: 'online' | 'paper' | null;
  created_at: Date;
  updated_at: Date | null;
}

const COLUMNS =
  "id, property_id, contract_type, status, fields, signature_fields, declined_reason, derived_from, to_char(review_delivered_on, 'YYYY-MM-DD') AS review_delivered_on, review_delivered_at, to_char(changed_after_delivery_on, 'YYYY-MM-DD') AS changed_after_delivery_on, signing_method, created_at, updated_at";

function toContract(row: ContractRow): Contract {
  // 欄位形狀由 contract_type 決定（MIL-73）。資料庫的 CHECK 與 createContract 保證兩者一致，
  // 欄位 contract_type 預設 'lease'，所以既有資料一律讀成租賃合約。
  return {
    id: row.id,
    property_id: row.property_id,
    contract_type: row.contract_type,
    status: row.status,
    // pg 與 PGlite 都會把 jsonb 轉成物件
    fields: row.fields,
    signature_fields: row.signature_fields,
    declined_reason: row.declined_reason,
    derived_from: row.derived_from,
    review_delivered_on: row.review_delivered_on,
    review_delivered_at: row.review_delivered_at ? row.review_delivered_at.toISOString() : null,
    changed_after_delivery_on: row.changed_after_delivery_on,
    signing_method: row.signing_method,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at ? row.updated_at.toISOString() : null,
  } as Contract;
}

/**
 * 新的在前。ULID 隨時間遞增，所以 id DESC 就是建立時間由新到舊。
 * 只列目前組織自己的合約：案件成員政策讓別的組織的案件成員也讀得到合約，合約清單不含那些。
 */
export async function listContracts(tx: OrgTx): Promise<Contract[]> {
  const { rows } = await tx.query<ContractRow>(
    `SELECT ${COLUMNS} FROM org.contracts WHERE org_id = current_setting('app.org_id', true) ORDER BY id DESC`,
  );
  return rows.map(toContract);
}

/** 案件的全部合約，新的在前，含草稿與已撤回、已拒簽的。 */
export async function listCaseContracts(tx: OrgTx, caseId: string): Promise<Contract[]> {
  const { rows } = await tx.query<ContractRow>(
    `SELECT ${COLUMNS} FROM org.contracts WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) ORDER BY id DESC`,
    [caseId],
  );
  return rows.map(toContract);
}

/** 合約所屬的案件 ID。沒有案件（遷移前、執業主體組織的合約、委託管理合約）或找不到回 null。 */
export async function getContractCaseId(tx: OrgTx, contractId: string): Promise<string | null> {
  const { rows } = await tx.query<{ case_id: string | null }>(
    `SELECT case_id FROM org.contracts WHERE id = $1 AND org_id = current_setting('app.org_id', true)`,
    [contractId],
  );
  return rows[0]?.case_id ?? null;
}

/** 合約所屬案件的編號與名稱，給麵包屑用（#877、ADR-0113 決議 8：合約在案件裡看）。沒有案件的舊合約是 null。 */
export async function getContractCase(tx: OrgTx, id: string): Promise<{ id: string; title: string } | null> {
  const { rows } = await tx.query<{ id: string; title: string }>(
    `SELECT c.id, c.title FROM org.contracts k JOIN org.cases c ON c.org_id = k.org_id AND c.id = k.case_id
      WHERE k.id = $1 AND k.org_id = current_setting('app.org_id', true)`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * 讀一份合約，找不到（含別的組織的合約）回 null。
 * 之後要在同一個交易改它時，傳 lock 'update'，讀到的狀態才不會被別的交易搶先改掉。
 * 只要確保狀態在交易期間不變（例如複製來源），傳 'share'。
 */
export async function getContract(tx: OrgTx, id: string, lock?: 'update' | 'share'): Promise<Contract | null> {
  const suffix = lock === 'update' ? ' FOR UPDATE' : lock === 'share' ? ' FOR SHARE' : '';
  // 帶 org_id：案件成員政策讓別的組織的案件成員也讀得到合約，這裡只認目前組織自己的合約
  const { rows } = await tx.query<ContractRow>(
    `SELECT ${COLUMNS} FROM org.contracts WHERE id = $1 AND org_id = current_setting('app.org_id', true)${suffix}`,
    [id],
  );
  return rows[0] ? toContract(rows[0]) : null;
}

/**
 * 鎖住這份合約，和同一件案件的全部草稿。之後要改或比對簽章的席位時，在讀寫任何一份之前呼叫（#1639）。
 * 席位是案件的，寫席位的觸發器會鎖住案件的全部草稿（0521）。先鎖自己的合約再寫席位時，同一件案件的兩份草稿會互等。
 * 依編號排序，和觸發器的順序相同。一開始就用 FOR UPDATE：先用較弱的鎖再升級，兩邊也會互等。
 * 鎖的順序是合約、案件，和 #1268（case-store/contract-subscription.ts）相同。
 */
export async function lockCaseDrafts(tx: OrgTx, contractId: string): Promise<void> {
  await tx.query(
    `SELECT 1 FROM org.contracts c
      WHERE c.org_id = current_setting('app.org_id', true)
        AND (c.id = $1 OR (c.status = 'draft' AND c.case_id = (SELECT x.case_id FROM org.contracts x WHERE x.id = $1 AND x.org_id = current_setting('app.org_id', true))))
      ORDER BY c.id FOR UPDATE OF c`,
    [contractId],
  );
}

// --- 合約歷程（ADR-0007）---

export interface ContractEventInput {
  type: ContractEventType;
  actor: ContractEventActor;
  note?: string | null;
}

interface EventRow {
  id: string;
  contract_id: string;
  type: ContractEventType;
  actor: ContractEventActor;
  note: string | null;
  created_at: Date;
}

/**
 * 寫入一筆歷程事件。append-only：資料庫連 UPDATE、DELETE 權限都沒給 app_rw，
 * 這個模組也刻意不提供更新或刪除單筆事件的函式。
 */
export async function appendContractEvent(tx: OrgTx, contractId: string, event: ContractEventInput, at: Date = new Date()): Promise<void> {
  await tx.query(
    `INSERT INTO org.contract_events (id, org_id, contract_id, type, actor, note, created_at)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6)`,
    [newUlid(), contractId, event.type, event.actor, event.note ?? null, at.toISOString()],
  );
}

/** 依發生順序（ULID 單調遞增）。 */
export async function listContractEvents(tx: OrgTx, contractId: string): Promise<ContractEvent[]> {
  const { rows } = await tx.query<EventRow>(
    'SELECT id, contract_id, type, actor, note, created_at FROM org.contract_events WHERE contract_id = $1 ORDER BY id ASC',
    [contractId],
  );
  return rows.map((row) => ({ ...row, created_at: row.created_at.toISOString() }));
}

// --- 建立、編輯、複製、刪除 ---

export interface NewContract {
  property_id: string | null;
  /** 所屬案件（MIL-115）。案件必須先建好。沒有案件的合約留空：執業主體組織的合約、委託管理合約。 */
  case_id?: string | null;
  fields: ContractFields;
  signature_fields?: SignatureField[];
  contract_type?: ContractType;
}

/**
 * 建立合約草稿，回傳合約 ID。合約、「建立」歷程事件與稽核事件在同一個交易（ADR-0007）。
 * property_id 必須是同組織的物件，否則複合外鍵 (org_id, property_id) 擋下，整筆回滾。
 */
export async function createContract(tx: OrgTx, values: NewContract, now: Date = new Date()): Promise<string> {
  const id = newUlid();
  const contractType = values.contract_type ?? 'lease';
  await tx.query(
    `INSERT INTO org.contracts (id, org_id, property_id, contract_type, fields, signature_fields, case_id, created_at)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4::jsonb, $5::jsonb, $6, $7)`,
    [
      id,
      values.property_id,
      contractType,
      JSON.stringify(values.fields),
      JSON.stringify(values.signature_fields ?? []),
      values.case_id ?? null,
      now.toISOString(),
    ],
  );
  await appendContractEvent(tx, id, { type: 'created', actor: 'landlord' }, now);
  // payload 不放姓名、地址、租金：canonical 寫入後刪不掉（ADR-0019 決議 5）
  await appendAudit(tx, {
    action: 'contract.create',
    object: { type: 'contract', id },
    payload: { property_id: values.property_id, contract_type: contractType },
  });
  return id;
}

/**
 * 寫入草稿的欄位與簽署區域。只有草稿能寫，回傳有沒有寫到。
 * 呼叫端先用 getContract(tx, id, 'update') 鎖住並讀目前的值，再合併要改的部分。
 */
export async function saveDraft(
  tx: OrgTx,
  id: string,
  next: { fields: ContractFields; signature_fields: SignatureField[] },
  now: Date = new Date(),
): Promise<boolean> {
  const { rows } = await tx.query(
    `UPDATE org.contracts SET fields = $2::jsonb, signature_fields = $3::jsonb, updated_at = $4
      WHERE id = $1 AND status = 'draft' RETURNING id`,
    [id, JSON.stringify(next.fields), JSON.stringify(next.signature_fields), now.toISOString()],
  );
  return rows.length > 0;
}

/**
 * 寫入草稿的簽署方式（#785）。只有草稿能寫，回傳有沒有寫到。不動 fields 與簽名框，所以不會清空交付日，送簽前得隨時改選。
 * 只收線上與紙本：選過之後不能改回「還沒選」（#1137）。
 */
export async function setDraftSigningMethod(tx: OrgTx, id: string, method: 'online' | 'paper', now: Date = new Date()): Promise<boolean> {
  const { rows } = await tx.query(
    `UPDATE org.contracts SET signing_method = $2, updated_at = $3
      WHERE id = $1 AND status = 'draft' RETURNING id`,
    [id, method, now.toISOString()],
  );
  return rows.length > 0;
}

/**
 * 送簽成立時記下這一次用的簽署方式（#1720）。在簽署任務成立的同一個交易呼叫，合約這時已經離開草稿。
 * 草稿選的方式和這一次指定的不同時才需要：之後列印的 PDF、紙本簽署的 route 都讀這一欄。
 * 不在送簽之前寫：送簽被擋下或失敗時，草稿選的簽署方式不得被改掉。回傳有沒有寫到。
 */
export async function recordSentSigningMethod(tx: OrgTx, id: string, method: 'online' | 'paper', now: Date): Promise<boolean> {
  const { rows } = await tx.query(
    `UPDATE org.contracts SET signing_method = $2, updated_at = $3
      WHERE id = $1 AND org_id = current_setting('app.org_id', true) AND status <> 'draft' RETURNING id`,
    [id, method, now.toISOString()],
  );
  return rows.length > 0;
}

/**
 * 記錄或清除草稿的交付日（MIL-242）。只有草稿能寫，回傳有沒有寫到。
 * 填寫的時間與填寫的人由資料庫的觸發器 contracts_review_delivery_guard 寫：呼叫端傳不進來。
 * 日期不得晚於台北日期的今天，也不得早於交付之後的內容最後改動日（changed_after_delivery_on，#1312），都由觸發器擋（23514）。
 * 呼叫端先用 reviewDeliveryDateIssue 檢查並回 400。
 * 呼叫端先用 getContract(tx, id, 'update') 鎖住並確認狀態與合約類型。
 */
export async function setReviewDelivery(tx: OrgTx, id: string, deliveredOn: string | null): Promise<boolean> {
  const { rows } = await tx.query(
    `UPDATE org.contracts SET review_delivered_on = $2::date, updated_at = now()
      WHERE id = $1 AND org_id = current_setting('app.org_id', true) AND status = 'draft' RETURNING id`,
    [id, deliveredOn],
  );
  return rows.length > 0;
}

/**
 * 複製為新草稿，回傳新合約 ID。來源不存在（含別的組織的合約）回 null。
 * 欄位沿用來源；乙方是案件現在的承租人（#1268，fieldsForCopy），屋主那一方是現在核對過的姓名（#1286）。來源契約不改。
 * 姓名在這裡就帶入，之後記錄的交付日才不會在送簽前的帶入時被清空（補示範資料的撤回後重送沿用舊交付日）。
 * 新約記「建立」、來源記「被複製為新草稿」，與稽核事件同交易寫入。
 * 衍生關聯（derived_from 欄位加建立事件附註）只在撤回修約路徑記錄；
 * 拒簽後的複製是純省時便利，不記衍生關聯（ADR-0006）。
 */
export async function copyContractAsDraft(tx: OrgTx, sourceId: string, now: Date = new Date()): Promise<string | null> {
  const source = await getContract(tx, sourceId, 'share');
  if (!source) return null;

  const isAmendment = source.status === 'voided';
  const derivedFrom = isAmendment ? source.id : null;
  const id = newUlid();
  // 新草稿留在同一個案件（P0-09 AC7）。案件的目前合約改指向它，由呼叫端的 attachContract 在同交易處理
  const caseId = await getContractCaseId(tx, source.id);
  // 沒有可用的核對姓名時留空白，和建立草稿相同，不沿用來源契約的舊名稱
  const copied = await preparePayeeCopy(tx, source.id, await refreshOwnerName(tx, source, await fieldsForCopy(tx, caseId, source), ''));
  const fields = copied.fields;
  await tx.query(
    `INSERT INTO org.contracts (id, org_id, property_id, contract_type, fields, signature_fields, derived_from, case_id, created_at)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)`,
    [id, source.property_id, source.contract_type, JSON.stringify(fields), JSON.stringify(source.signature_fields), derivedFrom, caseId, now.toISOString()],
  );
  // 收款帳號（#1336）不在合約欄位，另外複製。欄位裡的遮罩與版本號隨欄位複製；來源讀不到帳號時，新草稿不留遮罩與版本號
  await copied.commit(id);
  await appendContractEvent(tx, id, {
    type: 'created',
    actor: 'landlord',
    note: isAmendment ? `衍生自合約 #${shortUlid(source.id)}（撤回後修約）` : null,
  }, now);
  await appendContractEvent(tx, source.id, {
    type: 'copied',
    actor: 'landlord',
    note: `複製為新草稿：合約 #${shortUlid(id)}`,
  }, now);
  await appendAudit(tx, {
    action: 'contract.copy',
    object: { type: 'contract', id },
    payload: { source_id: source.id, derived: isAmendment },
  });
  return id;
}

export type DeleteDraftResult = 'deleted' | 'not_found' | 'not_draft' | 'has_co_owner_consent';

/**
 * 刪除草稿合約。歷程隨合約走，由外鍵一起刪除（UI 沒有單獨刪事件的入口）。
 * 稽核事件記「刪除」，與刪除同交易。非草稿不得刪。
 */
export async function deleteDraftContract(tx: OrgTx, id: string): Promise<DeleteDraftResult> {
  const contract = await getContract(tx, id, 'update');
  if (!contract) return 'not_found';
  if (contract.status !== 'draft') return 'not_draft';
  // 上傳過共有人同意書（含已撤下的）的草稿不能刪（MIL-227）：同意書只增不改，外鍵擋下刪除。同意書含第三人的個資，保存與刪除規則待資料段二與法務確認
  const { rows: consents } = await tx.query('SELECT 1 FROM org.co_owner_consents WHERE contract_id = $1 LIMIT 1', [id]);
  if (consents.length > 0) return 'has_co_owner_consent';
  await tx.query('DELETE FROM org.contracts WHERE id = $1', [id]);
  await appendAudit(tx, {
    action: 'contract.delete',
    object: { type: 'contract', id },
    payload: { property_id: contract.property_id },
  });
  return 'deleted';
}

// --- 狀態轉移 ---

export interface TransitionCommit {
  status: ContractStatus;
  event: ContractEventInput;
  declinedReason?: string | null;
}

/** 狀態轉移與歷程事件同一個交易寫入（ADR-0007）：任一失敗一起回滾。 */
export async function commitTransition(tx: OrgTx, contractId: string, commit: TransitionCommit, at: Date = new Date()): Promise<void> {
  const { rows } = await tx.query(
    `UPDATE org.contracts
        SET status = $2, declined_reason = COALESCE($3, declined_reason), updated_at = $4
      WHERE id = $1 RETURNING id`,
    [contractId, commit.status, commit.declinedReason ?? null, at.toISOString()],
  );
  if (rows.length === 0) throw new Error('合約不存在，無法轉移狀態');
  await appendContractEvent(tx, contractId, commit.event, at);
}

// --- 衍生關聯 ---

/**
 * 查一份合約的衍生鏈鄰居：前身是 derived_from 指向的合約，後繼是 derived_from 指向本約的合約們。
 * 只回編號與狀態，供詳情頁「關聯合約」分頁連結用。
 */
export async function getContractRelations(tx: OrgTx, contract: Pick<Contract, 'id' | 'derived_from'>): Promise<ContractRelations> {
  const predecessor = contract.derived_from
    ? ((await tx.query<ContractRelationRef>('SELECT id, status FROM org.contracts WHERE id = $1', [contract.derived_from])).rows[0] ?? null)
    : null;
  const { rows: successors } = await tx.query<ContractRelationRef>(
    'SELECT id, status FROM org.contracts WHERE derived_from = $1 ORDER BY id ASC',
    [contract.id],
  );
  return { derived_from: predecessor, derived_contracts: successors };
}
