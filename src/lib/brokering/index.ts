import { appendAudit } from '../audit';
import { listOrgEmployments } from '../practitioners/applicant';
import { signableBrokers } from '../practitioners/signable-managers';
import type { OrgTx } from '../pg/with-tx';

// 經紀業者替仲介成交的租約做的兩件事（#855，ADR-0106 決議 8、ADR-0112 決議 6）：指派自家的經紀人，上傳不動產說明書。
// 租約在別的組織，所以讀寫都走資料庫的定義者函式（0312_brokering.sql）。函式只認平台帶入的居間關係。

export interface BrokeringTask {
  leaseCaseId: string;
  /** 租約的案件狀態。草稿時才能指派與上傳。 */
  state: string;
  brokerEmploymentId: string | null;
  brokerName: string | null;
  disclosureStatus: 'draft' | 'signing' | 'completed' | 'declined' | 'voided' | null;
  disclosureFileName: string | null;
}

/** 居間這件委託租賃案件的租約。不是自己組織的委託租賃案件回空清單。 */
export async function listBrokeringTasks(tx: OrgTx, mandateCaseId: string): Promise<BrokeringTask[]> {
  const { rows } = await tx.query<{
    case_id: string;
    case_state: string;
    employment_id: string | null;
    broker_name: string | null;
    disclosure_status: BrokeringTask['disclosureStatus'];
    disclosure_file_name: string | null;
  }>('SELECT * FROM org.brokering_tasks($1)', [mandateCaseId]);
  return rows.map((r) => ({
    leaseCaseId: r.case_id,
    state: r.case_state,
    brokerEmploymentId: r.employment_id,
    brokerName: r.broker_name,
    disclosureStatus: r.disclosure_status,
    disclosureFileName: r.disclosure_file_name,
  }));
}

/** 自家現在能簽章的經紀人。 */
export async function brokerCandidates(tx: OrgTx, now: Date): Promise<{ employmentId: string; name: string }[]> {
  return signableBrokers(await listOrgEmployments(tx), now).map((e) => ({ employmentId: e.id, name: e.displayName }));
}

/** 授權鎖的是委託案件的經手紀錄。寫到租賃案件之前也必須鎖它的（ADR-0122 Consequences）。 */
async function lockBrokeredCase(tx: OrgTx, leaseCaseId: string): Promise<void> {
  await tx.query('SELECT registry.lock_brokered_case($1)', [leaseCaseId]);
}

/** 指派或改派。不是自家可簽章的經紀人回 false。居間關係與案件狀態由資料庫檢查。不動產說明書送簽處理中或簽署中，資料庫擋下（0526，CS002）。 */
export async function assignBroker(tx: OrgTx, input: { leaseCaseId: string; mandateCaseId: string; employmentId: string; actorPartyId: string; now: Date }): Promise<boolean> {
  if (!(await brokerCandidates(tx, input.now)).some((b) => b.employmentId === input.employmentId)) return false;
  await lockBrokeredCase(tx, input.leaseCaseId);
  await tx.query('SELECT org.assign_broker($1, $2, $3, $4)', [input.leaseCaseId, input.employmentId, input.actorPartyId, input.now.toISOString()]);
  await appendAudit(tx, { action: 'case.broker_assign', object: { type: 'case', id: input.mandateCaseId }, payload: { lease_case_id: input.leaseCaseId, employment_id: input.employmentId } });
  return true;
}

/** 租約所屬的組織。只給伺服器放檔案用，不得回給畫面。不是居間的草稿租約回 null。 */
export async function brokeredCaseOrg(tx: OrgTx, leaseCaseId: string): Promise<string | null> {
  const { rows } = await tx.query<{ org: string | null }>('SELECT registry.brokered_case_org($1) AS org', [leaseCaseId]);
  return rows[0]?.org ?? null;
}

/** 登記上傳的說明書。簽署中或已完成時回 false。送簽處理中由資料庫丟出 CS002，inOrgTx 轉成 409（contract-sending.ts，#1641）。 */
export async function submitDisclosure(
  tx: OrgTx,
  input: { leaseCaseId: string; mandateCaseId: string; file: { key: string; sha256: string; name: string; byteSize: number }; now: Date },
): Promise<boolean> {
  const { key, sha256, name, byteSize } = input.file;
  await lockBrokeredCase(tx, input.leaseCaseId);
  const { rows } = await tx.query<{ ok: boolean }>('SELECT org.submit_property_disclosure($1, $2, $3, $4, $5, $6) AS ok', [input.leaseCaseId, key, sha256, name, byteSize, input.now.toISOString()]);
  if (!rows[0].ok) return false;
  await appendAudit(tx, { action: 'case.disclosure_submit', object: { type: 'case', id: input.mandateCaseId }, payload: { lease_case_id: input.leaseCaseId, sha256 } });
  return true;
}
