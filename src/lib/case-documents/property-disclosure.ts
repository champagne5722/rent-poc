import { getCase } from '../case-store';
import { isBrokeredCase } from '../case-store/documents';
import { getContract } from '../contracts';
import { resolveContractOwnerName } from '../contracts/owner-name';
import { withPlatformParties } from '../contracts/platform-parties';
import { credentialStatusAt } from '../credential-status';
import { getFileStore, parseObjectKey, sha256Hex, type FileStore } from '../file-store';
import { partyLabels, practitionerTitle } from '../labels';
import type { OrgTx } from '../pg/with-tx';
import { PDF_PAGE_SIZE } from '../pdf';
import { getPracticeRegistry, txRunner } from '../practice-registry';
import { getAssignments } from '../practitioner-assignment/repository';
import { hasProxyOwnerEmail } from '../send-preconditions/proxy-owner';
import { buildCredentialSnapshot } from '../signature-records/snapshot';
import type { ContractSendRecord } from '../signature-records/types';
import { SIGNATURE_RULES_VERSION } from '../signature-routing';
import { documentSubject, signing } from '../signing-module';
import type { SigningModule } from '../signing-module/module';
import type { Signer } from '../signing-module/provider';
import { SigningRefusal } from '../signing-module/subscriber';
import { BROKER_SLOT } from '../practitioner-assignment/broker-slot';
import { appendDisclosureSignaturePage, type DisclosureSigner } from './disclosure-pdf';
import { currentDocument, getDocument, type CaseDocument } from './repository';
import type { DocumentSendContext } from './subscriber';

// 不動產說明書的送簽（#855，ADR-0112 決議 6）。經紀業者上傳檔案並指派經紀人，擬約的主辦組織送簽：
// 承租人的姓名與 Email 在租約草稿裡，經紀業者看不到（ADR-0106 決議 7）。依序由經紀人、出租人、承租人簽章。

/** 簽章紀錄的 rule_id。不動產說明書不在簽章分流規則表裡，席位固定。 */
const DISCLOSURE_RULE_ID = 'property_disclosure.broker';

export interface PreparedDisclosure {
  ok: true;
  document: CaseDocument;
  signers: (DisclosureSigner & { email: string })[];
  record: ContractSendRecord;
}

/** 送簽前的檢查。全部通過才回資料，否則回第一個原因。 */
export async function prepareDisclosure(tx: OrgTx, caseId: string, now: Date): Promise<PreparedDisclosure | { ok: false; message: string }> {
  const fail = (message: string) => ({ ok: false as const, message });
  const record = await getCase(tx, caseId);
  if (!record || record.caseKind !== 'lease' || !(await isBrokeredCase(tx, caseId))) return fail('這件案件不是仲介成交，不需要不動產說明書');
  const document = await currentDocument(tx, caseId, 'property_disclosure');
  if (!document || document.file === null) return fail('經紀業者還沒上傳不動產說明書');
  if (document.status === 'declined' || document.status === 'voided') return fail('上一份不動產說明書沒有完成簽署，請經紀業者重新上傳');
  if (document.status !== 'draft') return fail(document.status === 'completed' ? '不動產說明書已簽署完成' : '不動產說明書還在簽署中');
  // 出租人是核對過的姓名（#1286）：草稿存的是舊的姓名時，說明書也用帶入後的，和之後送簽的租約相同
  const stored = record.currentContractId === null ? null : await getContract(tx, record.currentContractId);
  const contract = stored && (await withPlatformParties(tx, stored));
  if (!contract || contract.contract_type !== 'lease' || contract.status !== 'draft') return fail('租賃契約書還在草稿時，才能送簽不動產說明書');
  // 出租人沒有可用的核對姓名時不送簽，不用草稿上的其他名稱代替（#1286）。說明書先簽完租約才送得出去，所以這裡和租約的送簽前檢查同一個判斷
  const ownerName = await resolveContractOwnerName(tx, contract);
  if (ownerName && !ownerName.ok) return fail(ownerName.message);
  const { landlordName, landlordEmail, tenantName, tenantEmail } = contract.fields;
  if ([landlordName, landlordEmail, tenantName, tenantEmail].some((v) => v.trim() === '')) return fail('請先在租賃契約書填好出租人與承租人的姓名與 Email');
  if (hasProxyOwnerEmail([landlordEmail, tenantEmail])) return fail('出租人或承租人沒有可以收信的 Email，不動產說明書不能線上簽署');

  const assignment = (await getAssignments(tx, contract.id)).find((a) => a.slot === BROKER_SLOT);
  if (!assignment) return fail('經紀業者還沒指派經紀人');
  const resolution = getPracticeRegistry(process.env, { run: txRunner(tx) });
  if (!resolution.available) return fail(resolution.reason);
  const broker = await resolution.registry.getPractitioner(assignment.practitionerId, { licenseKind: 'brokerage' });
  const entity = await resolution.registry.getEntity(assignment.entityId);
  if (!broker || !entity) return fail('找不到已指派的經紀人，請經紀業者重新指派');
  const status = credentialStatusAt(broker.credential, now.toISOString());
  if (!status.signable) return fail(`經紀人目前不能簽章：${status.issues.map((i) => i.message).join('、')}。請經紀業者重新指派`);

  const labels = partyLabels('lease');
  return {
    ok: true,
    document,
    signers: [
      { role: 'practitioner', title: practitionerTitle('real_estate_broker'), name: broker.name, email: broker.accountEmail, detail: `經紀業者：${entity.name}` },
      { role: 'party_a', title: labels.partyA, name: landlordName, email: landlordEmail, detail: `Email：${landlordEmail}` },
      { role: 'party_b', title: labels.partyB, name: tenantName, email: tenantEmail, detail: `Email：${tenantEmail}` },
    ],
    record: {
      signerIndex: 0,
      ruleId: DISCLOSURE_RULE_ID,
      statuteRef: '經紀條例 §22',
      ruleVersion: SIGNATURE_RULES_VERSION,
      practitionerId: broker.id,
      employmentId: broker.employmentId,
      entityId: assignment.entityId,
      licenseKind: 'brokerage',
      snapshotAtSend: buildCredentialSnapshot(broker, now.toISOString()),
    },
  };
}

export const DISCLOSURE_CHANGED_MESSAGE = '不動產說明書的檔案剛被換過，這次沒有送出。請確認檔案後重新送簽';
export const DISCLOSURE_CHANGED_CODE = 'disclosure_changed';

/** 讀檔之後檔案換過。這次送簽不成立（#1641）。 */
export class DisclosureFileChanged extends SigningRefusal {
  readonly code = DISCLOSURE_CHANGED_CODE;
  constructor() {
    super(409, DISCLOSURE_CHANGED_MESSAGE);
  }
}

/**
 * 鎖住說明書，草稿的檔案和 `sha256` 不同時丟 DisclosureFileChanged，呼叫端的交易回滾。和契約的 compareDraftContent 同一個做法（#1589）。
 * 鎖在交易結束才放開，所以比對之後、提交之前沒有人能換檔案。比的是檔案內容：重新上傳同一份檔案不算換過。
 * 說明書不存在或已經離開草稿時不比對，由簽署訂閱者擋下並說明原因。
 */
async function compareDisclosureFile(tx: OrgTx, documentId: string, sha256: string): Promise<void> {
  const locked = await getDocument(tx, documentId, { lock: true });
  if (locked?.status === 'draft' && locked.file?.sha256 !== sha256) throw new DisclosureFileChanged();
}

/**
 * 讀檔、接上簽署頁並送簽。建立簽署任務之前與寫回結果之前，各和登記的檔案比對一次。外部呼叫，不得在交易內。
 * deps 給種子與測試：換簽署模組、指定送簽時間、換讀檔的 FileStore。route 不傳，用預設的簽署模組、系統時鐘與正式的檔案儲存。
 */
export async function sendDisclosure({ document, signers, record }: PreparedDisclosure, deps: { signing?: Pick<SigningModule, 'send'>; at?: Date; files?: Pick<FileStore, 'read'> } = {}): Promise<void> {
  const file = document.file!;
  const bytes = await (deps.files ?? getFileStore('general')).read(parseObjectKey(file.key));
  // 檔案和登記的雜湊不同時不送：簽的必須是經紀業者上傳的那一份
  if (!bytes || sha256Hex(bytes) !== file.sha256) throw new Error(`不動產說明書 ${document.id} 的檔案和登記的雜湊不同`);
  const { pdf, fields } = await appendDisclosureSignaturePage(bytes, signers);
  await (deps.signing ?? signing).send(
    documentSubject('property_disclosure', document.id),
    { fileName: '不動產說明書', pdf, pageSize: PDF_PAGE_SIZE },
    signers.map((s): Signer => ({ role: s.role, name: s.name, email: s.email, signatureFields: fields.filter((f) => f.signer === s.role) })),
    {
      context: { kind: 'document_send', records: [record] } satisfies DocumentSendContext,
      verifyInTx: (tx) => compareDisclosureFile(tx, document.id, file.sha256),
      ...(deps.at ? { at: deps.at } : {}),
    },
  );
}
