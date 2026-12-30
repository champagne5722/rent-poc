import { dispatch, justActivated, lockSourceBeforeActivation, onCaseActivated } from '../case-store';
import type { CaseInput } from '../cases';
import { dbNow } from '../pg/clock';
import type { OrgTx } from '../pg/with-tx';
import { hasProxyOwnerEmail, ProxyOwnerSignRefusal } from '../send-preconditions/proxy-owner';
import type { ProgressOutcome } from '../signing-module/progress';
import type { SigningSubject } from '../signing-module/provider';
import { SigningRefusal, type SigningSubscriber } from '../signing-module/subscriber';
import { readSignSnapshots, voidLapsedDocument, writeSignSnapshots, type SignSnapshots } from './broker-signature';
import { insertSignatureRecords } from '../signature-records/repository';
import type { ContractSendRecord } from '../signature-records/types';
import { getDocument, moveDocument, type CaseDocument, type CaseDocumentType } from './repository';

// 附件二與不動產說明書的簽署訂閱者（#855，ADR-0112 決議 5、6）。文件的狀態是簽署進度的投影，和合約的訂閱者同一個做法：
// 帶 tx 的方法在簽署模組開的交易內執行，文件、案件與簽署進度一起提交或一起回滾。

const LABELS: Readonly<Record<CaseDocumentType, string>> = {
  sublease_consent: '轉租同意確認書',
  property_disclosure: '不動產說明書',
};

/** 送簽時原樣傳給 `onSent` 的資料：說明書的經紀人的簽章紀錄（經紀業條例第 22 條第 1 項第 5 款）。附件二沒有執業人員，不帶。 */
export interface DocumentSendContext {
  kind: 'document_send';
  records: ContractSendRecord[];
}

function isDocumentSendContext(value: unknown): value is DocumentSendContext {
  return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'document_send';
}

function caseInputOf(documentId: string, outcome: ProgressOutcome): CaseInput | null {
  switch (outcome.type) {
    case 'completed':
      return { type: 'document_completed', documentId };
    case 'declined':
      return { type: 'document_declined', documentId, reason: outcome.reason ?? null };
    case 'voided':
      return { type: 'document_voided', documentId };
    case 'signer_signed':
      return null;
  }
}

// now 只有測試傳。沒傳時，沒有指定時間的寫入由資料庫在寫入當下取（#856，ADR-0115 補充 1）。
export function createCaseDocumentSubscriber(type: CaseDocumentType, { now: nowOverride }: { now?: () => Date } = {}): SigningSubscriber {
  const label = LABELS[type];
  const nowIn = (tx: OrgTx): Promise<Date> => (nowOverride ? Promise.resolve(nowOverride()) : dbNow(tx));
  const find = async (tx: OrgTx, subject: SigningSubject, lock = false): Promise<CaseDocument | null> => {
    const document = await getDocument(tx, subject.id, { lock });
    return document?.type === type ? document : null;
  };
  const require = async (tx: OrgTx, subject: SigningSubject, lock = false): Promise<CaseDocument> => {
    const document = await find(tx, subject, lock);
    if (!document) throw new SigningRefusal(404, `${label}不存在`);
    return document;
  };
  const settle = async (tx: OrgTx, document: CaseDocument, outcome: ProgressOutcome, at: Date): Promise<void> => {
    const input = caseInputOf(document.id, outcome);
    if (input === null || outcome.type === 'signer_signed') return;
    // 重送的事件：文件已在結束的狀態，不再推進案件
    // 事件時間（at）重送時可能很早，文件與案件這一列的更新時間是處理當下
    const processed = await nowIn(tx);
    // 最後完成的可能是文件：和合約的訂閱者同一個上鎖順序（#1557）
    if (outcome.type === 'completed') await lockSourceBeforeActivation(tx, document.caseId);
    if (!(await moveDocument(tx, document.id, outcome.type, at, processed))) return;
    const result = await dispatch(tx, document.caseId, input, { now: at, recordedAt: processed });
    if (justActivated(result)) await onCaseActivated(tx, document.caseId, processed);
  };

  return {
    label,
    exists: async (tx, subject) => Boolean(await find(tx, subject)),
    currentStatus: async (tx, subject) => (await require(tx, subject)).status,
    isCompleted: async (tx, subject) => (await require(tx, subject)).status === 'completed',

    beforeSend: async (tx, subject) => {
      if ((await require(tx, subject, true)).status !== 'draft') throw new SigningRefusal(409, `僅草稿的${label}可送簽`);
    },

    onSent: async (tx, subject, { signers, context }) => {
      const document = await require(tx, subject, true);
      // 代辦帳號的 email 是保留網域，邀請永遠寄不到（MIL-258）。紙本任務的簽署人也不會有這種 email
      if (hasProxyOwnerEmail(signers.map((s) => s.email))) throw new ProxyOwnerSignRefusal();
      const at = await nowIn(tx);
      if (!(await moveDocument(tx, document.id, 'signing', at))) throw new SigningRefusal(409, `僅草稿的${label}可送簽`);
      if (isDocumentSendContext(context)) await insertSignatureRecords(tx, subject, context.records.map((r) => ({ ...r, concurrentRoles: [] })));
      await dispatch(tx, document.caseId, { type: 'document_sent', documentId: document.id }, { now: at });
    },

    prepareOutcome: async (subject, event, eventAt, read) =>
      event.type === 'signed' || event.type === 'completed' ? readSignSnapshots(subject, eventAt, read) : undefined,

    onOutcome: async (tx, subject, outcome, { eventAt, prepared }) => {
      const document = await require(tx, subject, true);
      await settle(tx, document, outcome, new Date(eventAt));
      await writeSignSnapshots(tx, subject, document.caseId, outcome, eventAt, prepared as SignSnapshots | undefined);
    },

    afterOutcome: voidLapsedDocument,

    voidWithoutTask: async (tx, subject) => {
      const document = await require(tx, subject, true);
      if (document.status !== 'signing') throw new SigningRefusal(409, `僅簽署中的${label}可撤回`);
      await settle(tx, document, { type: 'voided' }, await nowIn(tx));
    },

    // 檔案保存由簽署模組負責
    afterCompleted: async () => {},
  };
}
