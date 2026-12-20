// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import type { InspectionDemandNotice, InspectionSupplement, InspectionView } from '@/lib/inspection-records/types';
import type { HandoverComparison } from '@/lib/tenancy-records/compare';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import { INSPECTION_ERROR_TEXT, INSPECTION_TEXT, MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import { InspectionPanelBody, type PanelLoad } from './CaseInspectionPanel';
import { MoveOutPanelBody, type MoveOutPanelBodyProps } from './CaseMoveOutPanel';
import DemandNoticeForm from './DemandNoticeForm';
import { currentChoices } from './InspectionDraftForm';

// 案件詳情的退租點交區段（MIL-136 畫面段）：發起與取消退租、空狀態、草稿、逐列對照、待確認、催告、視為完成、等待點交證明、唯讀、錯誤碼。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。互動邏輯在 demand-form.test.ts 與 move-out-api.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

const CASE_ID = '01HZ0000000000000000000001';
const REC_ID = '01HZ0000000000000000000020';
const TODAY = '2026-11-29';

const members = [
  { partyId: 'P-LESSEE', displayName: '王承租', relation: 'lessee' as const, validUntil: null },
  { partyId: 'P-CO', displayName: '林共同', relation: 'co_lessee' as const, validUntil: null },
  { partyId: 'P-LESSOR', displayName: '陳出租', relation: 'lessor' as const, validUntil: null },
];

const emptyComparison = (): HandoverComparison => ({ rows: [], meters: [], hasRowDifferences: false, counts: { added: 0, missing: 0, changed: 0, unchanged: 0 } });

const COMPARISON: HandoverComparison = {
  rows: [
    { kind: 'unchanged', rowNo: 0, name: '冷氣', condition: '正常' },
    { kind: 'changed', rowNo: 1, name: '熱水器', from: '正常', to: '有水垢' },
    { kind: 'added', rowNo: 2, name: '除濕機', condition: '正常' },
    { kind: 'missing', rowNo: 3, name: '電視', condition: '正常' },
  ],
  meters: [
    { meter: 'electricity', moveIn: 1000, moveOut: 1234.5, delta: 234.5, status: 'increased' },
    { meter: 'gas', moveIn: 50, moveOut: 50, delta: 0, status: 'same' },
    { meter: 'water', moveIn: null, moveOut: null, delta: null, status: 'not_comparable' },
  ],
  hasRowDifferences: true,
  counts: { added: 1, missing: 1, changed: 1, unchanged: 1 },
};

const NOTICE: InspectionDemandNotice = {
  id: 'N1',
  recordId: REC_ID,
  noticedOn: '2026-11-20',
  deadlineOn: '2026-11-27',
  method: 'registered_letter',
  content: '請於期限前會同點交',
  recordedByName: '陳出租',
  createdAt: '2026-11-20T02:00:00.000Z',
};

type MoveOutState = InspectionView['record']['state'];

function view(state: MoveOutState, extra: Partial<InspectionView> = {}): InspectionView {
  const draft = state === 'draft';
  return {
    record: {
      id: REC_ID,
      caseId: CASE_ID,
      kind: 'move_out',
      state,
      inspectedOn: '2026-11-28',
      meters: { electricity: 1234.5, gas: 50, water: null },
      rows: [
        { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', condition: draft ? '' : '正常', note: '' },
        { rowNo: 1, movableId: '01MVB0000000000000TYNHAWCZ', provider: 'host', name: '熱水器', quantity: 1, repair: 'tenant', condition: draft ? '' : '有水垢', note: '' },
      ],
      note: '牆面有新的刮痕',
      createdByPartyId: 'P-LESSOR',
      createdAt: '2026-11-28T01:00:00.000Z',
      submittedAt: draft ? null : '2026-11-28T02:00:00.000Z',
      confirmedAt: state === 'confirmed' ? '2026-11-28T03:00:00.000Z' : null,
      deemedCompletedAt: state === 'deemed_completed' ? '2026-11-29T01:00:00.000Z' : null,
      deemedNoticeId: state === 'deemed_completed' ? 'N1' : null,
    },
    demand: { notices: [], latestDeadlineOn: null, deadlinePassed: false, canDeemCompleted: false },
    comparison: { baseline: 'move_in_record', moveInRecordId: 'IN1', comparison: COMPARISON },
    certificateExternalCompletion: null,
    photos: [],
    supplements: [],
    confirmations: [],
    progress: { requiredCount: 2, confirmedCount: 0 },
    ...extra,
  };
}

const lifecycle = { busy: null, failure: null, onStart: async () => true, onCancel: async () => true } as const;

function render(load: PanelLoad, props: Partial<MoveOutPanelBodyProps> = {}): string {
  const base: MoveOutPanelBodyProps = {
    caseId: CASE_ID,
    caseKind: 'lease',
    caseState: 'move_out',
    businessType: 'self_managed',
    canWrite: true,
    members,
    load,
    creating: false,
    createFailure: null,
    onCreate: () => undefined,
    onChanged: () => undefined,
    onReload: async () => undefined,
    lifecycle,
    today: TODAY,
  };
  return renderToStaticMarkup(createElement(AntApp, null, createElement(MoveOutPanelBody, { ...base, ...props })));
}

const ready = (views: InspectionView[], canWrite?: boolean): PanelLoad => ({ status: 'ready', views, canWrite });

/** 標記裡所有按鈕的文字，去掉標籤與空白。antd 會在兩個中文字的按鈕文字中間加空白。 */
function buttons(html: string): string[] {
  return [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ''));
}

const has = (html: string, label: string) => buttons(html).includes(label.replace(/\s+/g, ''));

describe('載入與無法操作', () => {
  it('載入中用 progress，不用 live region', () => {
    const html = render({ status: 'loading' });
    expect(html).toContain('<progress');
    expect(html).not.toContain('aria-live');
  });

  it('讀不到時顯示「目前無法操作」，沒有任何按鈕', () => {
    const html = render({ status: 'unavailable' });
    expect(html).toContain(INSPECTION_TEXT.unavailable);
    expect(buttons(html)).toEqual([]);
  });
});

describe('發起退租', () => {
  it('案件生效中：顯示說明與「發起退租」按鈕', () => {
    const html = render(ready([]), { caseState: 'active' });
    expect(html).toContain(MOVE_OUT_TEXT.startTitle);
    expect(html).toContain(MOVE_OUT_TEXT.startDetail);
    expect(has(html, MOVE_OUT_TEXT.startButton)).toBe(true);
    expect(has(html, MOVE_OUT_TEXT.cancelButton)).toBe(false);
  });

  it('先前取消退租留下草稿時，說明草稿會保留', () => {
    const html = render(ready([view('draft')]), { caseState: 'active' });
    expect(html).toContain(MOVE_OUT_TEXT.startDraftKept);
  });

  it('唯讀（屋主、viewer）：沒有按鈕，只說明', () => {
    const html = render(ready([]), { caseState: 'active', canWrite: false });
    expect(has(html, MOVE_OUT_TEXT.startButton)).toBe(false);
    expect(html).toContain(MOVE_OUT_TEXT.startReadOnly);
  });

  it('伺服器回 meta.canWrite 是 false（viewer）：沒有按鈕', () => {
    const html = render(ready([], false), { caseState: 'active' });
    expect(has(html, MOVE_OUT_TEXT.startButton)).toBe(false);
  });

  it('發起失敗：原因只顯示在確認視窗內（視窗關著時頁面上不重複），按鈕仍在', () => {
    const html = render(ready([]), { caseState: 'active', lifecycle: { ...lifecycle, failure: '案件必須在生效中，才能發起退租。請重新整理頁面。' } });
    expect(html).not.toContain('才能發起退租');
    expect(has(html, MOVE_OUT_TEXT.startButton)).toBe(true);
  });

  it('案件還沒生效：不顯示按鈕，說明生效後才能發起', () => {
    const html = render(ready([]), { caseState: 'signing' });
    expect(html).toContain(MOVE_OUT_TEXT.notActive);
    expect(buttons(html)).toEqual([]);
  });

  it('案件已進入結算中而且沒有退租點交：說明沒有退租點交', () => {
    const html = render(ready([]), { caseState: 'settling' });
    expect(html).toContain(MOVE_OUT_TEXT.noRecord);
  });
});

describe('退租中，還沒有退租點交（空狀態）', () => {
  it('顯示空狀態、「建立退租點交」與「取消退租」', () => {
    const html = render(ready([]));
    expect(html).toContain('還沒有退租點交');
    expect(has(html, '建立退租點交')).toBe(true);
    expect(has(html, MOVE_OUT_TEXT.cancelButton)).toBe(true);
  });

  it('唯讀：沒有任何按鈕', () => {
    const html = render(ready([]), { canWrite: false });
    expect(buttons(html)).toEqual([]);
    expect(html).toContain('出租人還沒有建立退租點交');
  });

  it('按下去後伺服器回 no_completed_contract：顯示退租點交的說法，按鈕還在', () => {
    const html = render(ready([]), { createFailure: { code: 'no_completed_contract', message: '伺服器訊息' } });
    expect(html).toContain('還不能建立退租點交');
    expect(has(html, '建立退租點交')).toBe(true);
  });

  it('按下去後伺服器回 equipment_too_large：按鈕消失，顯示退租點交的說法', () => {
    const html = render(ready([]), { createFailure: { code: 'equipment_too_large', message: '伺服器訊息' } });
    expect(has(html, '建立退租點交')).toBe(false);
    expect(html).toContain('不能建立退租點交');
  });
});

describe('退租點交草稿', () => {
  const html = render(ready([view('draft')]));

  it('表單沿用入住點交的欄位，確認視窗標題是「送出退租點交」', () => {
    expect(html).toContain('電表度數');
    expect(html).toContain('瓦斯表度數');
    expect(html).toContain('水表度數（選填）');
    expect(html).toContain(INSPECTION_TEXT.rowsTitle);
    expect(has(html, INSPECTION_TEXT.saveDraft)).toBe(true);
    expect(has(html, INSPECTION_TEXT.submit)).toBe(true);
  });

  it('草稿裡有與入住點交的逐列對照，並說明對照的是已儲存的草稿', () => {
    expect(html).toContain(MOVE_OUT_TEXT.comparisonTitle);
    expect(html).toContain(MOVE_OUT_TEXT.comparisonDraftNote);
    expect(html).toContain('熱水器');
  });

  it('草稿能取消退租', () => {
    expect(has(html, MOVE_OUT_TEXT.cancelButton)).toBe(true);
  });

  it('草稿沒有催告區', () => {
    expect(html).not.toContain(MOVE_OUT_TEXT.demandTitle);
  });
});

describe('逐列對照', () => {
  const html = render(ready([view('pending_lessee_confirmation')]));

  it('每列標示相同、有變動、新增、缺少，並列出入住時與退租時的狀態', () => {
    for (const label of ['相同', '有變動', '新增', '缺少']) expect(html).toContain(`>${label}<`);
    expect(html).toContain('入住時：正常');
    expect(html).toContain('退租時：有水垢');
    expect(html).toContain(MOVE_OUT_TEXT.comparisonRowAdded);
    expect(html).toContain(MOVE_OUT_TEXT.comparisonRowMissing);
    expect(html).toContain(MOVE_OUT_TEXT.comparisonCounts(COMPARISON.counts));
  });

  it('度數顯示入住、退租與差值', () => {
    expect(html).toContain('入住時：1000 度');
    expect(html).toContain('退租時：1234.5 度');
    expect(html).toContain('差：+234.5 度');
    expect(html).toContain('>增加<');
    expect(html).toContain('>相同<');
    expect(html).toContain('無入住度數可比');
  });

  it('只描述差異：不寫誰該負責，不寫扣多少', () => {
    const text = html.replace(/<[^>]*>/g, '');
    expect(text).not.toMatch(/扣|賠|負責|應由|費用/);
  });

  it('沒有入住點交：說明對照合約的設備附件，每列只顯示退租時的狀態，不標有變動', () => {
    const annex = view('pending_lessee_confirmation', {
      comparison: {
        baseline: 'contract_annex',
        moveInRecordId: null,
        comparison: {
          rows: [
            { kind: 'changed', rowNo: 0, name: '冷氣', from: '', to: '正常' },
            { kind: 'unchanged', rowNo: 1, name: '熱水器', condition: '' },
          ],
          meters: [
            { meter: 'electricity', moveIn: null, moveOut: 1234.5, delta: null, status: 'not_comparable' },
            { meter: 'gas', moveIn: null, moveOut: 50, delta: null, status: 'not_comparable' },
            { meter: 'water', moveIn: null, moveOut: null, delta: null, status: 'not_comparable' },
          ],
          hasRowDifferences: true,
          counts: { added: 0, missing: 0, changed: 1, unchanged: 1 },
        },
      },
    });
    const out = render(ready([annex]));
    expect(out).toContain(MOVE_OUT_TEXT.comparisonAnnexNote);
    expect(out).not.toContain('>有變動<');
    expect(out).toContain('退租時：正常');
    expect(out).toContain('退租時：未填');
    expect(out).toContain('無入住度數可比');
    expect(out).not.toContain('入住時：');
  });

  it('沒有設備列：顯示空說明', () => {
    const none = view('pending_lessee_confirmation', { comparison: { baseline: 'move_in_record', moveInRecordId: 'IN1', comparison: emptyComparison() } });
    expect(render(ready([none]))).toContain(MOVE_OUT_TEXT.comparisonEmpty);
  });
});

describe('待承租人確認', () => {
  const pending = view('pending_lessee_confirmation', {
    confirmations: [{ partyId: 'P-LESSEE', partyName: '王承租', relation: 'lessee', confirmedAt: '2026-11-28T02:30:00.000Z', method: 'link', recordedByName: null }],
    progress: { requiredCount: 2, confirmedCount: 1 },
  });
  const html = render(ready([pending]));

  it('顯示「待承租人確認」與每位承租人的確認狀態', () => {
    expect(html).toContain('待承租人確認');
    expect(html).toContain(INSPECTION_TEXT.waitingTitle);
    expect(html).toContain('已確認 1 位，共需 2 位');
    expect(html).toContain(INSPECTION_TEXT.confirmationPending);
  });

  it('承租人還沒全部確認：可以取消退租（R10，ADR-0016 決議 7）', () => {
    expect(has(html, MOVE_OUT_TEXT.cancelButton)).toBe(true);
    expect(html).not.toContain(MOVE_OUT_TEXT.cancelBlocked);
  });

  it('沒有代為確認的按鈕', () => {
    expect(buttons(html).some((b) => b.includes('確認'))).toBe(false);
  });

  it('出租人看得到「記催告」表單與「標記視為完成」按鈕', () => {
    expect(html).toContain(MOVE_OUT_TEXT.demandFormTitle);
    expect(has(html, MOVE_OUT_TEXT.demandSubmit)).toBe(true);
    expect(has(html, MOVE_OUT_TEXT.deemButton)).toBe(true);
  });

  it('沒有催告：標記視為完成停用，旁邊寫原因', () => {
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^]*?標記視為完成/);
    expect(html).toContain(MOVE_OUT_TEXT.deemBlockedNoNotice);
    expect(html).toContain(MOVE_OUT_TEXT.demandEmpty);
  });

  it('唯讀：看得到催告列表，沒有表單、標記按鈕與補充紀錄表單', () => {
    const readOnly = render(ready([view('pending_lessee_confirmation', { demand: { notices: [NOTICE], latestDeadlineOn: '2026-11-27', deadlinePassed: true, canDeemCompleted: true } })]), {
      canWrite: false,
    });
    expect(readOnly).toContain('請於期限前會同點交');
    expect(readOnly).toContain(MOVE_OUT_TEXT.demandUnmet);
    expect(readOnly).toContain('存證信函');
    expect(buttons(readOnly)).toEqual([]);
    expect(readOnly).not.toContain(MOVE_OUT_TEXT.demandFormTitle);
    expect(readOnly).not.toContain(INSPECTION_TEXT.supplementTitle);
  });
});

describe('催告表單', () => {
  const form = renderToStaticMarkup(createElement(AntApp, null, createElement(DemandNoticeForm, { caseId: CASE_ID, inspectionId: REC_ID, onChanged: () => undefined, today: TODAY })));

  it('欄位：催告日預設今天，所定期限沒有預設值，每個欄位有 label', () => {
    expect(form).toContain(`value="${TODAY}"`);
    expect(form).toMatch(/<input[^>]*name="deadlineOn"[^>]*value=""/);
    for (const label of ['催告日', '所定期限', '送達方式', '催告內容']) expect(form).toContain(label);
    expect(form).toMatch(/<label for="[^"]+-demand-noticedOn"/);
    expect(form).toMatch(/<label for="[^"]+-demand-deadlineOn"/);
    expect(form).toMatch(/<label for="[^"]+-demand-content"/);
  });

  it('所定期限旁寫「所定期限由你決定。平台不判斷期限是否相當。」，不顯示建議的天數與評語', () => {
    expect(form).toContain('所定期限由你決定。平台不判斷期限是否相當。');
    expect(form).not.toMatch(/建議|\d+\s*(天|日)|相當期限/);
  });

  it('所定期限最早是明天，催告日最晚是今天', () => {
    expect(form).toMatch(/<input[^>]*min="2026-11-30"[^>]*name="deadlineOn"/);
    expect(form).toMatch(/<input[^>]*max="2026-11-29"[^>]*name="noticedOn"/);
  });

  it('送出是原生的 submit 按鈕，錯誤要送出後才顯示', () => {
    expect(form).toMatch(/<button[^>]*type="submit"/);
    expect(form).not.toContain('aria-invalid');
  });
});

describe('標記視為完成', () => {
  const due = view('pending_lessee_confirmation', { demand: { notices: [NOTICE], latestDeadlineOn: '2026-11-27', deadlinePassed: true, canDeemCompleted: true } });

  it('canWrite 且 canDeemCompleted：按鈕能按，旁邊沒有原因', () => {
    const html = render(ready([due]));
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>[^]*?標記視為完成/);
    expect(html).not.toContain(MOVE_OUT_TEXT.deemBlockedNoNotice);
    expect(html).toContain('2026-11-27');
  });

  it('所定期限還沒屆至：停用，原因帶所定期限的日期', () => {
    const notDue = view('pending_lessee_confirmation', { demand: { notices: [{ ...NOTICE, deadlineOn: '2026-12-05' }], latestDeadlineOn: '2026-12-05', deadlinePassed: false, canDeemCompleted: false } });
    const html = render(ready([notDue]));
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^]*?標記視為完成/);
    expect(html).toContain('催告的所定期限（2026-12-05）還沒屆至');
  });

  it('確認文字照派工單：寫明條例第 12 條第 1 項、平台不判斷期限是否相當、不能撤銷', () => {
    expect(MOVE_OUT_TEXT.deemConfirmBody).toBe(
      '依租賃住宅市場發展及管理條例第 12 條第 1 項，標記這份退租點交視為完成。平台不判斷所定期限是否相當，請你自行確認。標記後不能撤銷，案件進入結算中。',
    );
  });

  it('完成之後：狀態標籤「視為完成」，顯示依據的催告與標記時間，案件進入結算中，沒有記催告與標記按鈕', () => {
    const deemed = view('deemed_completed', { demand: { notices: [NOTICE], latestDeadlineOn: '2026-11-27', deadlinePassed: true, canDeemCompleted: false } });
    const out = render(ready([deemed], false), { caseState: 'settling' });
    expect(out).toContain('>視為完成<');
    expect(out).toContain('ant-tag-warning');
    expect(out).toContain(MOVE_OUT_TEXT.deemedTitle);
    expect(out).toContain('催告日 2026-11-20');
    expect(out).toContain('所定期限 2026-11-27');
    expect(out).toContain(`${MOVE_OUT_TEXT.deemedAt}：2026-11-29`);
    expect(out).toContain(MOVE_OUT_TEXT.deemedDetail);
    expect(out).not.toContain(INSPECTION_TEXT.confirmedTitle);
    expect(buttons(out)).toEqual([]);
    expect(out).not.toContain(MOVE_OUT_TEXT.cancelBlocked);
  });
});

describe('確認之後', () => {
  const confirmed = view('confirmed', {
    confirmations: [
      { partyId: 'P-LESSEE', partyName: '王承租', relation: 'lessee', confirmedAt: '2026-11-28T02:30:00.000Z', method: 'link', recordedByName: null },
      { partyId: 'P-CO', partyName: '林共同', relation: 'co_lessee', confirmedAt: '2026-11-28T03:00:00.000Z', method: 'link', recordedByName: null },
    ],
    progress: { requiredCount: 2, confirmedCount: 2 },
  });

  it.each([
    ['代管租賃', { caseKind: 'lease', businessType: 'managed' }],
    ['包租', { caseKind: 'master_lease', businessType: null }],
    ['轉租', { caseKind: 'sublease', businessType: null }],
  ])('%s案件仍在退租中：寫「等待點交證明完成後，案件進入結算中」，留點交證明的位置，沒有結算按鈕', (_name, kind) => {
    const html = render(ready([confirmed]), kind);
    expect(html).toContain('點交已確認。等待點交證明完成後，案件進入結算中');
    expect(html).toContain(`>${CERTIFICATE_TEXT.title}<`);
    expect(html).not.toContain(INSPECTION_TEXT.confirmedTitle);
    expect(buttons(html).some((b) => b.includes('結算'))).toBe(false);
  });

  it('自管租賃案件：照案件狀態顯示，不寫等待點交證明', () => {
    const html = render(ready([confirmed]), { caseKind: 'lease', businessType: 'self_managed' });
    expect(html).toContain(INSPECTION_TEXT.confirmedTitle);
    expect(html).not.toContain('等待點交證明');
    expect(html).not.toContain(`>${CERTIFICATE_TEXT.title}<`);
  });

  it('案件已進入結算中：不再寫等待點交證明，點交證明區塊仍然顯示（完成的狀態與下載），沒有寫入控制項', () => {
    const html = render(ready([confirmed], false), { caseKind: 'lease', businessType: 'managed', caseState: 'settling' });
    expect(html).not.toContain('等待點交證明');
    expect(html).toContain(`>${CERTIFICATE_TEXT.title}<`);
    expect(buttons(html)).toEqual([]);
  });

  it('已確認的退租點交仍能新增補充紀錄（案件在退租中時）', () => {
    const html = render(ready([confirmed]), { caseKind: 'lease', businessType: 'self_managed' });
    expect(html).toContain(INSPECTION_TEXT.supplementTitle);
  });

  it('補充紀錄列表標明出租人與承租人', () => {
    const supplements: InspectionSupplement[] = [{ id: 'S1', recordId: REC_ID, authorSide: 'lessee_side', authorName: '王承租', stance: 'disagree', body: '水垢比紀錄嚴重', createdAt: '2026-11-28T05:00:00.000Z' }];
    const html = render(ready([view('confirmed', { supplements })]));
    expect(html).toContain('水垢比紀錄嚴重');
    expect(html).toContain('>承租人<');
    expect(html).toContain('>不同意<');
  });
});

describe('唯讀的退租點交', () => {
  it('草稿：說明出租人還在填寫，沒有表單與取消按鈕', () => {
    const html = render(ready([view('draft')]), { canWrite: false });
    expect(html).toContain(INSPECTION_TEXT.readOnlyDraft);
    expect(html).not.toContain('<input');
    expect(has(html, MOVE_OUT_TEXT.cancelButton)).toBe(false);
  });
});

describe('入住點交的面板仍照舊', () => {
  it('kind 預設 move_in：只有退租點交時顯示入住點交的空狀態', () => {
    const html = renderToStaticMarkup(
      createElement(
        AntApp,
        null,
        createElement(InspectionPanelBody, {
          caseId: CASE_ID,
          caseKind: 'lease',
          caseState: 'active',
          canWrite: true,
          members,
          load: ready([view('draft')]),
          creating: false,
          createFailure: null,
          onCreate: () => undefined,
          onChanged: () => undefined,
          onReload: async () => undefined,
        }),
      ),
    );
    expect(html).toContain(INSPECTION_TEXT.emptyTitle);
    expect(html).not.toContain('退租');
  });

  it('伺服器回 meta.canWrite 是 false（viewer）：入住點交的空狀態沒有建立按鈕', () => {
    const html = renderToStaticMarkup(
      createElement(
        AntApp,
        null,
        createElement(InspectionPanelBody, {
          caseId: CASE_ID,
          caseKind: 'lease',
          caseState: 'active',
          canWrite: true,
          members,
          load: ready([], false),
          creating: false,
          createFailure: null,
          onCreate: () => undefined,
          onChanged: () => undefined,
          onReload: async () => undefined,
        }),
      ),
    );
    expect(has(html, INSPECTION_TEXT.createButton)).toBe(false);
  });
});

describe('錯誤碼', () => {
  it('入住與退租共用的碼，文字不再寫死「入住點交」', () => {
    expect(INSPECTION_ERROR_TEXT.kind_not_supported).not.toContain('目前只能建立入住點交');
  });
});

describe('現在的設備（#520）', () => {
  const AC = { movableId: 'NEW', name: '冷氣', model: '新型', quantity: 1 };
  const withCurrent = (state: MoveOutState): InspectionView => {
    const v = view(state);
    return {
      ...v,
      record: { ...v.record, rows: [{ ...v.record.rows[0], current: AC, notInUnit: false }, { ...v.record.rows[1], current: null, notInUnit: true }] },
      currentOptions: [{ provider: 'host', ...AC }],
    };
  };

  it('草稿每一列有選單，顯示系統預填的種類、型號與目前的數量，或不在這個租賃單位', () => {
    const html = render(ready([withCurrent('draft')]));
    expect(html).toContain(INSPECTION_TEXT.rowCurrent);
    expect(html).toContain('冷氣（新型），數量 1');
    expect(html).toContain(INSPECTION_TEXT.rowNotInUnit);
  });

  it('送出後只讀，內容照樣看得到', () => {
    const html = render(ready([withCurrent('confirmed')]));
    expect(html).toContain(`${INSPECTION_TEXT.rowCurrent}：冷氣（新型），數量 1`);
    expect(html).toContain(`${INSPECTION_TEXT.rowCurrent}：${INSPECTION_TEXT.rowNotInUnit}`);
  });

  it('選單只列提供者相同的動產，加上不在這個租賃單位；已存的那一件不在清單時照樣列出', () => {
    const row = { provider: 'host' as const, current: { movableId: 'GONE', name: '冷氣', model: null, quantity: 1 } };
    expect(currentChoices(row, [{ provider: 'host', ...AC }, { provider: 'owner', ...AC, movableId: 'OWNER' }])).toEqual([
      { value: 'GONE', label: '冷氣，數量 1' },
      { value: 'NEW', label: '冷氣（新型），數量 1' },
      { value: 'not_in_unit', label: INSPECTION_TEXT.rowNotInUnit },
    ]);
  });
});
