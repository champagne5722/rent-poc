// 合約 PDF 的簽署欄印哪些執業人員（#1679）。席位屬於案件，送簽後可能換人；已送簽的合約不得改寫（ADR-0006），所以印送簽當時的人。

import { practitionerTitle } from '../labels';
import type { OrgTx } from '../pg/with-tx';
import type { PracticeRegistryResolution } from '../practice-registry';
import { listSignatureRecords, listSignatureRecordSigners } from '../signature-records/repository';
import { loadContractRoutingFacts } from '../signature-routing/repository';
import type { Contract } from '../types';
import { getAssignments } from './repository';
import type { PractitionerAssignmentInput, PrintedPractitioner } from './seats';
import { loadPrintedPractitioners } from './service';

/** 送簽當時的執業人員，取自簽章紀錄與它參照的簽署人列。兩者寫入後不改。 */
interface SentPractitioner {
  slot: string;
  name: string;
  title?: string;
  entityId: string;
}

export type PrintedSource =
  | { kind: 'sent'; practitioners: SentPractitioner[] }
  | { kind: 'seats'; routing: Awaited<ReturnType<typeof loadContractRoutingFacts>>; assignments: readonly PractitionerAssignmentInput[] };

/** 交易內讀：草稿是案件席位上的人，離開草稿後是送簽當時的人。沒有簽章紀錄的合約（例如兩方合約）照席位。 */
export async function readPrintedSource(tx: OrgTx, contract: Pick<Contract, 'id' | 'status'>): Promise<PrintedSource> {
  const records = contract.status === 'draft' ? [] : await listSignatureRecords(tx, contract.id);
  if (records.length === 0) {
    return { kind: 'seats', routing: await loadContractRoutingFacts(tx, contract.id), assignments: await getAssignments(tx, contract.id) };
  }
  const signers = await listSignatureRecordSigners(tx, contract.id);
  return {
    kind: 'sent',
    practitioners: records.map((r) => ({
      slot: r.ruleId,
      name: signers.get(r.signerId)!.name,
      ...(r.snapshotAtSend.certificateKind ? { title: practitionerTitle(r.snapshotAtSend.certificateKind) } : {}),
      entityId: r.entityId,
    })),
  };
}

/** 交易外查登錄，回傳以席位 rule_id 為鍵的執業人員。查不到執業主體的席位留底線。 */
export async function loadPrintedOf(source: PrintedSource, resolution: PracticeRegistryResolution): Promise<Record<string, PrintedPractitioner>> {
  // 分流條件有問題或尚未指派時留底線
  if (source.kind === 'seats') return source.routing.ok ? loadPrintedPractitioners(source.routing.facts, source.assignments, resolution) : {};
  if (!resolution.available) return {};
  const { registry } = resolution;
  const printed: Record<string, PrintedPractitioner> = {};
  for (const { slot, entityId, ...person } of source.practitioners) {
    const entity = await registry.getEntity(entityId);
    if (entity) printed[slot] = { ...person, entityName: entity.name };
  }
  return printed;
}
