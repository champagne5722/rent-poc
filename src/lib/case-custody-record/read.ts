import { getFileStore, readVerifiedPhoto } from '../file-store';
import type { OrgTx } from '../pg/with-tx';
import { fileNameWithoutContacts, knownContacts, withoutContacts, type KnownContacts } from './contacts';
import type { HandedOverCase, HandedOverCaseSummary, HandedOverFileKind, HandedOverFileRef } from './types';

// 讀前一手的紀錄（#1593）。資料庫函式回的是整列，這裡逐欄挑出能給人看的。
// 新增欄位前先想：它會不會透露迄日之後的事、是不是聯絡資料。types.ts 的檔頭列了不放的東西。
// 清單與紀錄回傳前整份拿掉文字裡的 Email 與電話（contacts.ts），新欄位自動涵蓋；編號欄位照名稱原樣回傳。檔名在 filesOf 處理，下載時也用同一個。
// 資料庫函式另外回這件案件已知的聯絡資料（contacts），只用來比對，不得回傳、寫進紀錄檔或錯誤訊息。

type Row = Record<string, unknown>;
type Tables = Record<string, Row[] | undefined>;

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const textOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const numberOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
const time = (v: unknown): string => new Date(text(v)).toISOString();
const timeOrNull = (v: unknown): string | null => (textOrNull(v) ? time(v) : null);
const objectOf = (v: unknown): Row => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Row) : {});
const sum = (rows: Row[], amount: (r: Row) => number) => rows.reduce((total, r) => total + amount(r), 0);

export async function listHandedOverCases(tx: OrgTx): Promise<HandedOverCaseSummary[]> {
  const { rows } = await tx.query<{ case_id: string; title: string; case_kind: string; state: string; started_at: Date; ended_at: Date; contacts?: unknown[] }>(
    'SELECT case_id, title, case_kind, state, started_at, ended_at, contacts FROM org.handed_over_cases()',
  );
  return rows.map((r) =>
    withoutContacts(
      {
        caseId: r.case_id,
        title: r.title,
        caseKind: r.case_kind as HandedOverCaseSummary['caseKind'],
        state: r.state as HandedOverCaseSummary['state'],
        startedAt: r.started_at.toISOString(),
        endedAt: r.ended_at.toISOString(),
      },
      knownContacts(r.contacts ?? []),
    ),
  );
}

interface LoadedRecord {
  startedAt: string;
  endedAt: string;
  tables: Tables;
  known: KnownContacts;
}

async function loadRecord(tx: OrgTx, caseId: string): Promise<LoadedRecord | null> {
  const { rows } = await tx.query<{ record: (Omit<LoadedRecord, 'known'> & { contacts?: unknown[] }) | null }>('SELECT org.handled_case_record($1) AS record', [caseId]);
  const { record } = rows[0];
  return record && { startedAt: record.startedAt, endedAt: record.endedAt, tables: record.tables, known: knownContacts(record.contacts ?? []) };
}

/** 一件案件在迄日那一刻的紀錄。今天還在經手、從來沒有經手、案件不存在都回 null，分不出差別。 */
export async function getHandedOverCase(tx: OrgTx, caseId: string): Promise<HandedOverCase | null> {
  const record = await loadRecord(tx, caseId);
  const theCase = record?.tables.cases?.[0];
  if (!record || !theCase) return null;
  const all = (table: string): Row[] => record.tables[table] ?? [];
  const of = (table: string, column: string, id: unknown): Row[] => all(table).filter((r) => r[column] === id);
  const depositAccount = `liability.deposit.${caseId}`;
  const external = (id: unknown) => of('inspection_external_completions', 'inspection_id', id)[0];
  const settlement = all('case_settlements')[0];

  return withoutContacts({
    caseId,
    title: text(theCase.title),
    caseKind: theCase.case_kind as HandedOverCase['caseKind'],
    state: theCase.state as HandedOverCase['state'],
    startedAt: time(record.startedAt),
    endedAt: time(record.endedAt),
    businessType: theCase.business_type as HandedOverCase['businessType'],
    termStart: textOrNull(theCase.term_start),
    termEnd: textOrNull(theCase.term_end),
    monthlyRent: numberOrNull(theCase.monthly_rent),
    socialHousing: theCase.social_housing === true,
    targets: all('case_targets').map((r) => ({ assetType: text(r.asset_type), assetId: text(r.asset_id), rentalUnitId: textOrNull(r.rental_unit_id) })),
    events: all('case_events').map((r) => {
      const payload = objectOf(r.payload);
      return {
        id: text(r.id),
        type: text(r.type),
        fromState: r.from_state as HandedOverCase['state'] | null,
        toState: r.to_state as HandedOverCase['state'] | null,
        note: textOrNull(payload.note) ?? textOrNull(payload.reason),
        occurredAt: time(r.occurred_at),
      };
    }),
    contracts: all('contracts').map((r) => {
      const fields = objectOf(r.fields);
      return {
        id: text(r.id),
        contractType: r.contract_type as HandedOverCase['contracts'][number]['contractType'],
        status: text(r.status),
        // 只取姓名。契約欄位裡還有雙方的 Email、電話與地址，不回
        parties: {
          partyA: textOrNull(fields.landlordName) ?? textOrNull(fields.mandatorName),
          partyB: textOrNull(fields.tenantName) ?? textOrNull(fields.mandataryName),
        },
        propertyName: textOrNull(fields.propertyName),
        propertyAddress: textOrNull(fields.propertyAddress),
        rent: numberOrNull(fields.rent),
        deposit: numberOrNull(fields.deposit),
        startDate: textOrNull(fields.startDate) ?? textOrNull(fields.termStart),
        endDate: textOrNull(fields.endDate) ?? textOrNull(fields.termEnd),
        createdAt: time(r.created_at),
        events: of('contract_events', 'contract_id', r.id).map((e) => ({ id: text(e.id), type: text(e.type), note: textOrNull(e.note), createdAt: time(e.created_at) })),
        mandateItems: of('contract_mandate_items', 'contract_id', r.id).map((m) => ({
          propertyId: text(m.property_id),
          propertyName: text(m.property_name),
          propertyAddress: text(m.property_address),
          rentalUnitId: textOrNull(m.rental_unit_id),
        })),
      };
    }),
    documents: all('documents').map((r) => ({
      id: text(r.id),
      documentType: text(r.document_type),
      status: text(r.status),
      completedAt: timeOrNull(r.completed_at),
      createdAt: time(r.created_at),
    })),
    signTasks: all('sign_tasks').map((r) => ({
      id: text(r.id),
      subjectType: text(r.subject_type),
      subjectId: text(r.subject_id),
      status: text(r.status),
      createdAt: time(r.created_at),
    })),
    periods: all('receivable_periods').map((r) => ({
      id: text(r.id),
      periodKey: text(r.period_key),
      periodStart: text(r.period_start),
      periodEnd: text(r.period_end),
      dueDate: text(r.due_date),
      amount: Number(r.amount),
      kind: text(r.kind),
      state: text(r.state),
      allocated: sum(of('receipt_allocations', 'period_id', r.id).filter((a) => a.active === true), (a) => Number(a.amount)),
    })),
    receipts: all('receipt_confirmations').map((r) => ({
      id: text(r.id),
      purpose: text(r.purpose),
      amount: Number(r.amount),
      valueDate: text(r.value_date),
      source: text(r.source),
      recordedAt: time(r.recorded_at),
    })),
    deposit: {
      expectedAmount: numberOrNull(all('deposit_ledgers')[0]?.expected_amount),
      balance: sum(of('ledger_entries', 'account', depositAccount), (e) => Number(e.credit) - Number(e.debit)),
    },
    journals: all('ledger_journals').map((r) => ({
      id: text(r.id),
      businessEventType: text(r.business_event_type),
      reason: textOrNull(r.reason),
      effectiveDate: text(r.effective_date),
      postedAt: time(r.posted_at),
      entries: of('ledger_entries', 'journal_id', r.id)
        .sort((a, b) => Number(a.line_no) - Number(b.line_no))
        .map((e) => ({ account: text(e.account), debit: Number(e.debit), credit: Number(e.credit) })),
    })),
    settlement: settlement
      ? { id: text(settlement.id), method: text(settlement.method), settledOn: text(settlement.settled_on), note: textOrNull(settlement.note), recordedAt: time(settlement.created_at) }
      : null,
    inspections: all('inspection_records').map((r) => ({
      id: text(r.id),
      kind: text(r.kind),
      state: text(r.state),
      inspectedOn: textOrNull(r.inspected_on),
      electricityReading: numberOrNull(r.electricity_reading),
      gasReading: numberOrNull(r.gas_reading),
      waterReading: numberOrNull(r.water_reading),
      note: text(r.note),
      equipmentRows: r.equipment_rows,
      submittedAt: timeOrNull(r.submitted_at),
      confirmedAt: timeOrNull(r.confirmed_at),
      createdAt: time(r.created_at),
      supplements: of('inspection_supplements', 'record_id', r.id).map((s) => ({
        id: text(s.id),
        authorSide: text(s.author_side),
        stance: text(s.stance),
        body: text(s.body),
        createdAt: time(s.created_at),
      })),
      confirmations: of('inspection_confirmations', 'record_id', r.id).map((c) => ({
        id: text(c.id),
        relation: text(c.relation),
        method: text(c.method),
        confirmedAt: time(c.confirmed_at),
      })),
      demandNotices: of('inspection_demand_notices', 'record_id', r.id).map((n) => ({
        id: text(n.id),
        noticedOn: text(n.noticed_on),
        deadlineOn: text(n.deadline_on),
        method: text(n.method),
        content: text(n.content),
      })),
      certificates: of('inspection_certificates', 'inspection_id', r.id).map((c) => ({
        id: text(c.id),
        kind: text(c.kind),
        state: text(c.state),
        createdAt: time(c.created_at),
        completedAt: timeOrNull(c.completed_at),
      })),
      externalCompletion: external(r.id)
        ? { id: text(external(r.id).id), completedOn: text(external(r.id).completed_on), note: text(external(r.id).note), createdAt: time(external(r.id).created_at) }
        : null,
    })),
    repairs: all('repair_records').map((r) => ({
      id: text(r.id),
      recordKind: text(r.record_kind),
      state: text(r.state),
      reportedOn: text(r.reported_on),
      location: text(r.location),
      description: text(r.description),
      liabilityBasis: textOrNull(r.liability_basis),
      startedAt: timeOrNull(r.started_at),
      completedOn: textOrNull(r.completed_on),
      completedAt: timeOrNull(r.completed_at),
      cost: numberOrNull(r.cost),
      payer: textOrNull(r.payer),
      cancelReason: textOrNull(r.cancel_reason),
      cancelledAt: timeOrNull(r.cancelled_at),
      createdAt: time(r.created_at),
      internalNotes: of('repair_internal_notes', 'record_id', r.id).map((n) => ({ id: text(n.id), body: text(n.body), createdAt: time(n.created_at) })),
    })),
    files: filesOf(record).map(({ kind, id, recordId, fileName, contentType }) => ({ kind, id, recordId, fileName, contentType })),
  }, record.known);
}

const PDF = 'application/pdf';

/** 紀錄裡的檔案。沒有存到檔案的列（還沒保存、沒附憑證）略過。 */
function filesOf({ tables, known }: LoadedRecord): HandedOverFileRef[] {
  const subjectOfTask = new Map((tables.sign_tasks ?? []).map((t) => [t.id, t.subject_id]));
  const pick = (table: string, kind: HandedOverFileKind, map: (r: Row) => { recordId: unknown; key: unknown; sha: unknown; name: unknown; type?: unknown }): HandedOverFileRef[] =>
    (tables[table] ?? []).flatMap((r) => {
      const f = map(r);
      const [objectKey, sha256] = [textOrNull(f.key), textOrNull(f.sha)];
      if (!objectKey || !sha256) return [];
      return [{ kind, id: text(r.id), recordId: text(f.recordId), fileName: fileNameWithoutContacts(text(f.name), kind, known), contentType: textOrNull(f.type) ?? PDF, objectKey, sha256 }];
    });
  const diagrams = new Map((tables.contract_layout_diagrams ?? []).map((d) => [d.id, d]));
  return [
    ...(tables.contracts ?? []).flatMap((c): HandedOverFileRef[] => {
      const d = diagrams.get(objectOf(c.fields).layoutDiagramId);
      if (!d) return [];
      return [{ kind: 'layout_diagram', id: text(d.id), recordId: text(c.id), fileName: '位置格局示意圖.jpg', contentType: 'image/jpeg', objectKey: text(d.object_key), sha256: text(d.sha256) }];
    }),
    ...pick('sign_task_files', 'signed_file', (r) => ({
      recordId: subjectOfTask.get(r.sign_task_id),
      key: r.status === 'saved' ? r.object_key : null,
      sha: r.sha256,
      name: r.file_name,
      type: r.content_type,
    })),
    ...pick('documents', 'document', (r) => ({ recordId: r.id, key: r.file_key, sha: r.file_sha256, name: r.file_name })),
    ...pick('inspection_photos', 'inspection_photo', (r) => ({ recordId: r.record_id, key: r.object_key, sha: r.sha256, name: r.file_name, type: r.content_type })),
    ...pick('inspection_external_completions', 'inspection_scan', (r) => ({
      recordId: r.inspection_id,
      key: r.scan_key,
      sha: r.scan_sha256,
      name: r.scan_name,
      type: r.scan_content_type,
    })),
    ...pick('repair_photos', 'repair_photo', (r) => ({ recordId: r.record_id, key: r.object_key, sha: r.sha256, name: r.file_name, type: r.content_type })),
    ...pick('receipt_confirmations', 'receipt_evidence', (r) => ({
      recordId: r.id,
      key: r.evidence_key,
      sha: r.evidence_sha256,
      name: r.evidence_name,
      type: r.evidence_content_type,
    })),
    ...pick('case_settlements', 'settlement_evidence', (r) => ({
      recordId: r.id,
      key: r.evidence_key,
      sha: r.evidence_sha256,
      name: r.evidence_name,
      type: r.evidence_content_type,
    })),
  ];
}

/** 紀錄裡的一個檔案的位置。讀不到紀錄、檔案不在紀錄裡都回 null。 */
export async function findHandedOverFile(tx: OrgTx, caseId: string, kind: string, fileId: string): Promise<HandedOverFileRef | null> {
  const record = await loadRecord(tx, caseId);
  return (record && filesOf(record).find((f) => f.kind === kind && f.id === fileId)) ?? null;
}

/** 讀檔並核對雜湊。檔案不在或內容和紀錄不同時回 null。在交易外呼叫。 */
export async function openHandedOverFile(ref: HandedOverFileRef): Promise<Uint8Array | null> {
  return readVerifiedPhoto(getFileStore(ref.kind === 'signed_file' ? 'signed-document' : 'general'), ref);
}
