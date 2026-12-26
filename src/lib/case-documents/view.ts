import { brokerCandidates, listBrokeringTasks, type BrokeringTask } from '../brokering';
import { isBrokeredCase, type CaseRecord } from '../case-store';
import { getContract } from '../contracts';
import { usesConditionAnnex } from '../master-lease-clauses';
import type { OrgTx } from '../pg/with-tx';
import { getAssignments } from '../practitioner-assignment/repository';
import { BROKER_SLOT } from '../practitioner-assignment/broker-slot';
import { consentsInSigning, currentDocument, type CaseDocument, type CaseDocumentType } from './repository';

// 案件頁「其他簽署文件」與「仲介成交的租約」兩區的資料（#855）。只給主辦組織。

export interface CaseDocumentView {
  type: CaseDocumentType;
  /** 還沒建立是 null。 */
  id: string | null;
  status: CaseDocument['status'] | null;
  fileName: string | null;
  /** 現在能按送簽。附件二平常和契約書一起送，這裡只在要單獨重送時為真。 */
  canSend: boolean;
  /** 不動產說明書：經紀業者指派經紀人了沒。附件二是 null。 */
  brokerAssigned: boolean | null;
  /** 附件二：不是目前的那一份，卻還在簽署中的較早一份。只有 #1673 之前的舊資料會有，要先撤回它。 */
  olderInSigning?: string | null;
}

export async function loadCaseDocumentViews(tx: OrgTx, record: CaseRecord): Promise<CaseDocumentView[]> {
  const contract = record.currentContractId === null ? null : await getContract(tx, record.currentContractId);
  const inProgress = record.state === 'draft' || record.state === 'signing';
  if (record.caseKind === 'master_lease') {
    const document = await currentDocument(tx, record.id, 'sublease_consent');
    // 範本 v3 以下的包租合約沒有附件二
    if (!document && !(contract?.contract_type === 'master_lease' && usesConditionAnnex(contract.fields))) return [];
    const open = document?.status === 'signing' || document?.status === 'completed';
    return [
      {
        type: 'sublease_consent',
        id: document?.id ?? null,
        status: document?.status ?? null,
        fileName: null,
        canSend: record.state === 'signing' && contract !== null && contract.status !== 'draft' && !open,
        brokerAssigned: null,
        olderInSigning: (await consentsInSigning(tx, record.id)).find((id) => id !== document?.id) ?? null,
      },
    ];
  }
  if (record.caseKind !== 'lease' || !(await isBrokeredCase(tx, record.id))) return [];
  const document = await currentDocument(tx, record.id, 'property_disclosure');
  const brokerAssigned = contract !== null && (await getAssignments(tx, contract.id)).some((a) => a.slot === BROKER_SLOT);
  return [
    {
      type: 'property_disclosure',
      id: document?.id ?? null,
      status: document?.status ?? null,
      fileName: document?.file?.name ?? null,
      canSend: inProgress && contract?.status === 'draft' && document?.status === 'draft' && document.file !== null && brokerAssigned,
      brokerAssigned,
    },
  ];
}

export interface BrokeringView {
  tasks: BrokeringTask[];
  candidates: { employmentId: string; name: string }[];
}

/** 經紀業者的委託租賃案件：仲介成交的租約要做的事。還沒有成交的租約時是 null。 */
export async function loadBrokeringView(tx: OrgTx, record: CaseRecord, now: Date): Promise<BrokeringView | null> {
  if (record.caseKind !== 'letting_mandate') return null;
  const tasks = await listBrokeringTasks(tx, record.id);
  return tasks.length === 0 ? null : { tasks, candidates: await brokerCandidates(tx, now) };
}
