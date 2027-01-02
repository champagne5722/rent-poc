import { describe, expect, it } from 'vitest';
import type { InspectionView } from '../inspection-records/types';
import type { RepairRecord, RepairView } from '../repairs/types';
import { certificate as certificateRow } from '@/lib/inspection-certificates/certificate-fixtures';
import { toTenantCertificateStatus, toTenantInspectionView, toTenantRepairView } from './views';

// 承租人端白名單 mapper 的單元測試（MIL-141）。純函式，沒有資料庫。
// 重點：repository 的 view 多了新欄位時，承租人端不會自動多出來（鍵集合固定），別人的 party ID 與內部備註不出現。

const ME = '01HZZZZZZZZZZZZZZZZZZZZZME';
const STAFF = '01HZZZZZZZZZZZZZZZZZZZSTAF';
const OTHER = '01HZZZZZZZZZZZZZZZZZZZOTHR';

function repair(over: Partial<RepairRecord> = {}): RepairView {
  const record: RepairRecord = {
    id: 'R1',
    caseId: 'C1',
    kind: 'repair',
    relatedRecordId: null,
    rentalUnitId: 'UNIT-SECRET',
    state: 'completed',
    reporterPartyId: ME,
    reporterName: '王小明',
    reporterRelation: 'lessee',
    reportChannel: 'platform',
    reportedOn: '2026-11-01',
    location: '浴室',
    description: '漏水',
    annexRow: null,
    liabilityBasis: null,
    lessorNotifiedOn: null,
    lessorNotifiedVia: null,
    demandOn: null,
    demandVia: null,
    demandDeadline: null,
    lessorRespondedOn: null,
    lessorResponse: '',
    entryNoticeOn: null,
    impactScope: '',
    impactFrom: null,
    impactTo: null,
    lesseeTerminatedOn: null,
    handlerPartyId: STAFF,
    handlerName: '處理人',
    startedAt: null,
    completedOn: '2026-11-03',
    repairedBy: '水電行',
    cost: 1500,
    payer: 'lessor',
    advancedBy: 'lessor',
    settlementMethod: 'reimbursement',
    settlementOn: '2026-11-10',
    completedAt: null,
    cancelReason: '',
    cancelledAt: null,
    createdByPartyId: STAFF,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: null,
    ...over,
  };
  return {
    record,
    photos: [{ id: 'P1', recordId: 'R1', caption: '', fileName: 'a.jpg', contentType: 'image/jpeg', byteSize: 3, createdAt: '2026-11-01T00:00:00.000Z' }],
    internalNotes: [{ id: 'N1', recordId: 'R1', authorName: '內部人員', body: '內部備註全文', createdAt: '2026-11-01T00:00:00.000Z' }],
  };
}

const REPAIR_KEYS = [
  'advancedBy', 'annexRow', 'cancelReason', 'cancelledAt', 'caseId', 'completedAt', 'completedOn', 'cost', 'createdAt', 'demandDeadline', 'demandOn', 'demandVia',
  'description', 'entryNoticeOn', 'handlerName', 'id', 'impactFrom', 'impactScope', 'impactTo', 'kind', 'lessorNotifiedOn', 'lessorNotifiedVia', 'lessorResponse',
  'lessorRespondedOn', 'lesseeTerminatedOn', 'liabilityBasis', 'location', 'payer', 'relatedRecordId', 'repairedBy', 'reportChannel', 'reportedByMe', 'reportedOn',
  'reporterName', 'reporterRelation', 'settlementMethod', 'settlementOn', 'startedAt', 'state', 'updatedAt',
].sort();

describe('toTenantRepairView', () => {
  it('鍵集合固定，沒有 party ID、租賃單位與內部備註', () => {
    const view = toTenantRepairView(repair(), ME);
    expect(Object.keys(view).sort()).toEqual(['photos', 'record']);
    expect(Object.keys(view.record).sort()).toEqual(REPAIR_KEYS);
    const text = JSON.stringify(view);
    for (const secret of [ME, STAFF, 'UNIT-SECRET', '內部備註全文', '內部人員', 'internalNotes']) expect(text).not.toContain(secret);
  });

  it('repository 的 view 多出新欄位，不會自動出現在承租人端', () => {
    const source = repair();
    const widened = { ...source, record: { ...source.record, secretNew: 'x' }, extra: 'y' } as unknown as RepairView;
    const view = toTenantRepairView(widened, ME);
    expect(JSON.stringify(view)).not.toMatch(/secretNew|extra/);
  });

  it('reportedByMe 只看目前登入的承租人', () => {
    expect(toTenantRepairView(repair(), ME).record.reportedByMe).toBe(true);
    expect(toTenantRepairView(repair(), OTHER).record.reportedByMe).toBe(false);
    expect(toTenantRepairView(repair({ reporterPartyId: STAFF, reporterRelation: 'host' }), ME).record.reportedByMe).toBe(false);
  });

  it('費用、付款方、墊付人、償還方式與日期：付款方與墊付人都不是承租人時濾掉', () => {
    const r = toTenantRepairView(repair(), ME).record;
    expect(r).toMatchObject({ cost: null, payer: null, advancedBy: null, settlementMethod: null, settlementOn: null });
  });

  it.each([
    ['付款方是承租人', { payer: 'lessee' as const, advancedBy: 'lessor' as const }],
    ['墊付人是承租人', { payer: 'lessor' as const, advancedBy: 'lessee' as const }],
  ])('%s：整筆原樣給', (_name, over) => {
    const r = toTenantRepairView(repair(over), ME).record;
    expect(r).toMatchObject({ cost: 1500, settlementMethod: 'reimbursement', settlementOn: '2026-11-10', ...over });
  });

  it('處理人與出租人回應的文字保留（民法第 430 條催告的依據），處理人的 party ID 不保留', () => {
    const r = toTenantRepairView(repair({ lessorResponse: '已安排', handlerName: '處理人' }), ME).record;
    expect(r).toMatchObject({ lessorResponse: '已安排', handlerName: '處理人' });
    expect(JSON.stringify(r)).not.toContain(STAFF);
  });
});

function inspection(): InspectionView {
  return {
    record: {
      id: 'I1',
      caseId: 'C1',
      kind: 'move_in',
      state: 'pending_lessee_confirmation',
      inspectedOn: '2026-11-29',
      meters: { electricity: 1, gas: 2, water: null },
      rows: [{ rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', condition: '正常', note: '' }],
      note: '',
      createdByPartyId: STAFF,
      createdAt: '2026-11-29T00:00:00.000Z',
      submittedAt: '2026-11-29T01:00:00.000Z',
      confirmedAt: null,
      deemedCompletedAt: null,
      deemedNoticeId: null,
    },
    photos: [],
    supplements: [{ id: 'S1', recordId: 'I1', authorSide: 'lessee_side', authorName: '王小明', stance: 'disagree', body: '壞的', createdAt: '2026-11-29T02:00:00.000Z' }],
    confirmations: [
      { partyId: ME, partyName: '王小明', relation: 'lessee', confirmedAt: '2026-11-29T02:00:00.000Z', method: 'link', recordedByName: null },
      { partyId: OTHER, partyName: '李小華', relation: 'co_lessee', confirmedAt: '2026-11-29T03:00:00.000Z', method: 'link', recordedByName: null },
    ],
    progress: { requiredCount: 3, confirmedCount: 2 },
    demand: {
      notices: [
        { id: 'D1', recordId: 'I1', noticedOn: '2026-12-01', deadlineOn: '2026-12-10', method: 'email', content: '請配合點交', recordedByName: '出租方人員', createdAt: '2026-12-01T00:00:00.000Z' },
      ],
      latestDeadlineOn: '2026-12-10',
      deadlinePassed: false,
      canDeemCompleted: false,
    },
    comparison: null,
    certificateExternalCompletion: null,
  };
}

describe('toTenantInspectionView', () => {
  it('點交證明在系統外完成：只帶完成日期與記錄時間，不帶備註與掃描檔（MIL-254）', () => {
    const full = { completedOn: '2026-12-05', recordedAt: '2026-12-06T01:00:00.000Z', note: '紙本已完成', scanName: 'scan.pdf', scanKey: 'org/x/inspection-completion/y.pdf' };
    const view = toTenantInspectionView({ ...inspection(), certificateExternalCompletion: full as never }, ME);
    expect(view.certificateExternalCompletion).toEqual({ completedOn: '2026-12-05', recordedAt: '2026-12-06T01:00:00.000Z' });
    const text = JSON.stringify(view);
    for (const secret of ['紙本已完成', 'scan.pdf', 'inspection-completion']) expect(text).not.toContain(secret);
  });

  it('鍵集合固定，沒有 party ID、建立人、催告記錄人與出租方才用的欄位', () => {
    const view = toTenantInspectionView(inspection(), ME);
    expect(Object.keys(view).sort()).toEqual(['certificateExternalCompletion', 'comparison', 'confirmations', 'demand', 'photos', 'progress', 'record', 'supplements']);
    expect(Object.keys(view.record).sort()).toEqual(
      ['caseId', 'confirmedAt', 'createdAt', 'deemedCompletedAt', 'deemedNoticeId', 'id', 'inspectedOn', 'kind', 'meters', 'note', 'rows', 'state', 'submittedAt'].sort(),
    );
    expect(Object.keys(view.demand).sort()).toEqual(['deadlinePassed', 'latestDeadlineOn', 'notices']);
    expect(Object.keys(view.demand.notices[0]).sort()).toEqual(['content', 'createdAt', 'deadlineOn', 'id', 'method', 'noticedOn', 'recordId']);
    const text = JSON.stringify(view);
    for (const secret of [ME, OTHER, STAFF, '出租方人員', 'canDeemCompleted', 'createdByPartyId', 'partyId']) expect(text).not.toContain(secret);
  });

  it('確認進度保留共同承租人的名字，用 isMe 標示自己', () => {
    const view = toTenantInspectionView(inspection(), ME);
    expect(view.confirmations).toEqual([
      { partyName: '王小明', relation: 'lessee', confirmedAt: '2026-11-29T02:00:00.000Z', isMe: true },
      { partyName: '李小華', relation: 'co_lessee', confirmedAt: '2026-11-29T03:00:00.000Z', isMe: false },
    ]);
    expect(view.progress).toEqual({ requiredCount: 3, confirmedCount: 2 });
    expect(toTenantInspectionView(inspection(), 'nobody').confirmations.every((c) => !c.isMe)).toBe(true);
  });
});

describe('toTenantCertificateStatus', () => {
  it('鍵集合固定，沒有內容快照、產出人、雜湊與規則版本', () => {
    const status = toTenantCertificateStatus(
      certificateRow({ state: 'completed', kind: 'move_out', sentAt: '2026-12-01T02:00:00.000Z', completedAt: '2026-12-02T02:00:00.000Z', ruleId: 'RULE-SECRET', ruleVersion: 3, generatedByPartyId: STAFF }),
    );
    expect(Object.keys(status).sort()).toEqual(['canDownload', 'completedAt', 'contentIntact', 'id', 'inspectionId', 'kind', 'lapseReason', 'lapsedAt', 'sentAt', 'state']);
    expect(status).toMatchObject({ state: 'completed', kind: 'move_out', contentIntact: true, completedAt: '2026-12-02T02:00:00.000Z' });
    const text = JSON.stringify(status);
    for (const secret of [STAFF, 'RULE-SECRET', '"content"', 'contentSha256', 'ruleId', 'generatedByPartyId', 'caseId']) expect(text).not.toContain(secret);
  });

  it('內容不完整的旗標照原樣給，畫面據此不給下載', () => {
    expect(toTenantCertificateStatus(certificateRow({ contentIntact: false })).contentIntact).toBe(false);
  });
});
