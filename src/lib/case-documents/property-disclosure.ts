import { getCase, type CaseRecord } from '../case-store';
import { isBrokeredCase } from '../case-store/documents';
import { getContract, lockCaseDrafts } from '../contracts/repository';
import { resolveContractOwnerName } from '../contracts/owner-name';
import { withPlatformParties } from '../contracts/platform-parties';
import { credentialStatusAt } from '../credential-status';
import { getFileStore, parseObjectKey, sha256Hex, type FileStore } from '../file-store';
import { partyLabels, practitionerTitle } from '../labels';
import { dbNow } from '../pg/clock';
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
import { lockCase } from '../sublease-consent-delivery/store';
import { BROKER_SLOT } from '../practitioner-assignment/broker-slot';
import { appendDisclosureSignaturePage, type DisclosureSigner } from './disclosure-pdf';
import { currentDocument, getDocument, type CaseDocument } from './repository';
import type { DocumentSendContext } from './subscriber';

// 不動產說明書的送簽（#855，ADR-0112 決議 6）。經紀業者上傳檔案並指派經紀人，擬約的主辦組織送簽：
// 承租人的姓名與 Email 在租約草稿裡，經紀業者看不到（ADR-0106 決議 7）。依序由經紀人、出租人、承租人簽章。

/** 簽章紀錄的 rule_id。不動產說明書不在簽章分流規則表裡，席位固定。 */
const DISCLOSURE_RULE_ID = 'property_disclosure.broker';

/** 不動產說明書現在該怎麼簽：三位簽署人、他們取自哪一份租約草稿，與經紀人的簽章紀錄。 */
interface DisclosureSigners {
  ok: true;
  /** 出租人與承租人取自哪一份租約草稿。 */
  contractId: string;
  signers: (DisclosureSigner & { email: string })[];
  record: ContractSendRecord;
}

export interface PreparedDisclosure extends DisclosureSigners {
  document: CaseDocument;
}

type Refusal = { ok: false; message: string };
const fail = (message: string): Refusal => ({ ok: false, message });

/** 送簽前的檢查。全部通過才回資料，否則回第一個原因。 */
export async function prepareDisclosure(tx: OrgTx, caseId: string, now: Date): Promise<PreparedDisclosure | Refusal> {
  const record = await getCase(tx, caseId);
  if (!record || record.caseKind !== 'lease' || !(await isBrokeredCase(tx, caseId))) return fail('這件案件不是仲介成交，不需要不動產說明書');
  const document = await currentDocument(tx, caseId, 'property_disclosure');
  if (!document || document.file === null) return fail('經紀業者還沒上傳不動產說明書');
  if (document.status === 'declined' || document.status === 'voided') return fail('上一份不動產說明書沒有完成簽署，請經紀業者重新上傳');
  if (document.status !== 'draft') return fail(document.status === 'completed' ? '不動產說明書已簽署完成' : '不動產說明書還在簽署中');
  const current = await readSigners(tx, record, now);
  return current.ok ? { ...current, document } : current;
}

/**
 * 讀現在該由誰簽不動產說明書。送簽前的檢查與送簽時的比對共用，兩邊的規則才會相同。
 * 當事人的四個欄位（姓名與 Email）寫在三處，改一處必須改另外兩處：這裡、合約 route 的 disclosurePartiesOf
 *（src/app/api/contracts/[id]/route.ts）、資料庫的 org.contracts_disclosure_sending_guard（migration 0526）。
 */
async function readSigners(tx: OrgTx, record: CaseRecord, now: Date): Promise<DisclosureSigners | Refusal> {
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
    contractId: contract.id,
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

export const DISCLOSURE_CHANGED_CODE = 'disclosure_changed';

/** 讀取之後，不動產說明書的檔案、簽署人、案件或租約草稿變了。這次送簽不成立（#1641、#1654）。訊息寫明是哪一種。 */
export class DisclosureChanged extends SigningRefusal {
  readonly code = DISCLOSURE_CHANGED_CODE;
  constructor(message: string) {
    super(409, message);
  }
}

/** 兩次讀到的簽署人哪裡不同。沒有不同回 null。重新指派同一位經紀人不算改派。 */
function signersDifference(before: DisclosureSigners, now: DisclosureSigners): string | null {
  const parties = (s: DisclosureSigners) => JSON.stringify(s.signers.filter((x) => x.role !== 'practitioner').map((x) => [x.role, x.name, x.email]));
  if (parties(before) !== parties(now)) return '租約草稿的出租人或承租人剛被改過，這次沒有送出。請確認後重新送簽';
  if (before.record.employmentId !== now.record.employmentId || before.record.entityId !== now.record.entityId) return '經紀業者剛改派經紀人，這次沒有送出。請確認後重新送簽';
  return brokerRegistration(before) === brokerRegistration(now) ? null : '經紀人的登錄資料剛有變更，這次沒有送出。請確認後重新送簽';
}

/**
 * 簽署頁與寄送用到的經紀人資料（姓名、Email、經紀業者），加上遮罩證號與證書的有效期限。簽章紀錄的其他欄位不比對：
 * - 判定時點與查驗編號：例行重新查驗也會換，簽的內容沒有變。
 * - 證書種類、各層狀態、許可期限、任職起迄：不印在簽署頁。能不能簽章由 readSigners 用現在的登錄重新判定，不能簽章時送簽不成立。
 *   仍然能簽章時照常送出，簽章紀錄留的是送簽前讀到的值。
 */
function brokerRegistration({ signers, record }: DisclosureSigners): string {
  const broker = signers.find((s) => s.role === 'practitioner')!;
  const { certificateNoMasked, validUntil } = record.snapshotAtSend;
  return JSON.stringify([broker.name, broker.email, broker.detail, certificateNoMasked, validUntil]);
}

type RegistryScope = <R>(tx: OrgTx, fn: () => Promise<R>) => Promise<R>;

/**
 * 和送簽前讀到的比對，不同時丟 DisclosureChanged，呼叫端的交易回滾。和契約的 compareDraftContent 同一個做法（#1589）。
 *
 * 依序鎖住租約草稿、案件、不動產說明書，順序和修改的路徑相同（lockCaseDrafts、lockCase），和簽署結果與撤回相反（見下方）。鎖在交易結束才放開，
 * 所以比對之後、提交之前沒有人能換檔案、換當事人、改派經紀人、放棄案件或刪除草稿（migration 0523、0526）。
 * 檔案比的是內容：重新上傳同一份檔案不算換過。
 * 不動產說明書不存在或已經離開草稿時不比對，由簽署模組與簽署訂閱者擋下並說明原因。
 */
async function compareDisclosure(tx: OrgTx, prepared: PreparedDisclosure, at: Date | undefined, inRegistry: RegistryScope): Promise<void> {
  const { document } = prepared;
  await lockCaseDrafts(tx, prepared.contractId);
  // 已離開草稿時不鎖案件：簽署結果與撤回先鎖不動產說明書再寫案件，這裡握著案件等不動產說明書就會互等。它們不鎖合約，所以握著合約沒有關係。
  // 必須在鎖住合約之後才看：另一次送簽也先鎖合約，等到它提交，才看得到不動產說明書已在簽署中。看到草稿之後，別的送簽進不來，它就一直是草稿
  if ((await getDocument(tx, document.id))?.status !== 'draft') return;
  await lockCase(tx, document.caseId);
  const locked = await getDocument(tx, document.id, { lock: true });
  if (locked?.status !== 'draft') return;
  const record = await getCase(tx, document.caseId);
  // 刪掉唯一的草稿會一起放棄案件，所以先看草稿
  if (!record?.currentContractId) throw new DisclosureChanged('租約草稿剛被刪除，不動產說明書沒有送出');
  if (record.currentContractId !== prepared.contractId) throw new DisclosureChanged('租約草稿剛換成另一份，這次沒有送出。請確認後重新送簽');
  if (record.state === 'aborted') throw new DisclosureChanged('案件剛被放棄，不動產說明書沒有送出');
  if (locked.file?.sha256 !== document.file!.sha256) throw new DisclosureChanged('不動產說明書的檔案剛被換過，這次沒有送出。請確認檔案後重新送簽');
  const now = at ?? (await dbNow(tx));
  const current = await inRegistry(tx, () => readSigners(tx, record, now));
  if (!current.ok) throw new DisclosureChanged(`${current.message}。這次沒有送出`);
  const difference = signersDifference(prepared, current);
  if (difference !== null) throw new DisclosureChanged(difference);
}

export interface SendDisclosureDeps {
  signing?: Pick<SigningModule, 'send'>;
  at?: Date;
  files?: Pick<FileStore, 'read'>;
  /** 在交易內查登錄的方式。種子換過登錄的 adapter 時必須傳（交易不得巢狀）。 */
  inRegistry?: RegistryScope;
}

/**
 * 讀檔、接上簽署頁並送簽。建立簽署任務之前與寫回結果之前，各和現在的檔案、簽署人與案件比對一次。外部呼叫，不得在交易內。
 * deps 給種子與測試：換簽署模組、指定送簽時間、換讀檔的 FileStore、換查登錄的方式。route 不傳，用預設的簽署模組、系統時鐘與正式的檔案儲存。
 */
export async function sendDisclosure(prepared: PreparedDisclosure, deps: SendDisclosureDeps = {}): Promise<void> {
  const { document, signers, record } = prepared;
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
      verifyInTx: (tx) => compareDisclosure(tx, prepared, deps.at, deps.inRegistry ?? ((_tx, fn) => fn())),
      ...(deps.at ? { at: deps.at } : {}),
    },
  );
}
