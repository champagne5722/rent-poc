// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import type { InspectionPhoto, InspectionSupplement, InspectionView } from '@/lib/inspection-records/types';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import { INSPECTION_ERROR_TEXT, INSPECTION_TEXT } from '@/lib/labels/inspection-labels';
import { InspectionPanelBody, type InspectionPanelBodyProps, type PanelLoad } from './CaseInspectionPanel';

// 案件詳情的入住點交分頁（MIL-135 畫面段）：空狀態、草稿、待承租人確認、已確認、補充紀錄、錯誤碼。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。互動邏輯在 form-state.test.ts 與 inspection-api.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

const CASE_ID = '01HZ0000000000000000000001';
const REC_ID = '01HZ0000000000000000000010';

const members = [
  { partyId: 'P-LESSEE', displayName: '王承租', relation: 'lessee' as const, validUntil: null },
  { partyId: 'P-CO', displayName: '林共同', relation: 'co_lessee' as const, validUntil: null },
  { partyId: 'P-LESSOR', displayName: '陳出租', relation: 'lessor' as const, validUntil: null },
];

function view(state: 'draft' | 'pending_lessee_confirmation' | 'confirmed', extra: Partial<InspectionView> = {}): InspectionView {
  return {
    record: {
      id: REC_ID,
      caseId: CASE_ID,
      kind: 'move_in',
      state,
      inspectedOn: '2026-11-29',
      meters: { electricity: 1234.5, gas: 88, water: null },
      rows: [
        { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', condition: state === 'draft' ? '' : '正常', note: state === 'draft' ? '' : '遙控器兩支' },
        { rowNo: 1, movableId: '01MVB0000000000000TYNHAWCZ', provider: 'host', name: '熱水器', quantity: 1, repair: 'tenant', condition: state === 'draft' ? '' : '有水垢', note: '' },
      ],
      note: '客廳牆面有一處舊的水漬',
      createdByPartyId: 'P-LESSOR',
      createdAt: '2026-11-29T01:00:00.000Z',
      submittedAt: state === 'draft' ? null : '2026-11-29T02:00:00.000Z',
      confirmedAt: state === 'confirmed' ? '2026-11-29T03:00:00.000Z' : null,
      deemedCompletedAt: null,
      deemedNoticeId: null,
    },
    demand: { notices: [], latestDeadlineOn: null, deadlinePassed: false, canDeemCompleted: false },
    comparison: null,
    certificateExternalCompletion: null,
    photos: [],
    supplements: [],
    confirmations: [],
    progress: { requiredCount: 2, confirmedCount: 0 },
    ...extra,
  };
}

function photo(id: string, extra: Partial<InspectionPhoto> = {}): InspectionPhoto {
  return { id, recordId: REC_ID, supplementId: null, rowNo: null, caption: '', fileName: `${id}.jpg`, contentType: 'image/jpeg', byteSize: 1000, createdAt: '2026-11-29T01:30:00.000Z', ...extra };
}

function render(load: PanelLoad, props: Partial<InspectionPanelBodyProps> = {}): string {
  const base: InspectionPanelBodyProps = {
    caseId: CASE_ID,
    caseKind: 'lease',
    caseState: 'active',
    canWrite: true,
    members,
    load,
    creating: false,
    createFailure: null,
    onCreate: () => undefined,
    onChanged: () => undefined,
    onReload: async () => undefined,
  };
  return renderToStaticMarkup(createElement(AntApp, null, createElement(InspectionPanelBody, { ...base, ...props })));
}

const ready = (...views: InspectionView[]): PanelLoad => ({ status: 'ready', views });

/** 標記裡有沒有這個文字的按鈕。antd 會在兩個中文字的按鈕文字中間加空白，例如「送 出」。 */
function hasButton(html: string, text: string): boolean {
  const spaced = text.length === 2 ? `${text[0]} ?${text[1]}` : text;
  return new RegExp(`<button[^>]*><span>${spaced}</span></button>`).test(html);
}

describe('載入與無法操作', () => {
  it('載入中用 progress，不用 live region', () => {
    const html = render({ status: 'loading' });
    expect(html).toContain('<progress');
    expect(html).toContain(`aria-label="${INSPECTION_TEXT.loading}"`);
    expect(html).not.toContain('aria-live');
  });

  it('讀不到時一律顯示「目前無法操作」，不顯示建立按鈕', () => {
    const html = render({ status: 'unavailable' });
    expect(html).toContain(INSPECTION_TEXT.unavailable);
    expect(hasButton(html, INSPECTION_TEXT.createButton)).toBe(false);
  });
});

describe('沒有入住點交（空狀態）', () => {
  it('租賃案件生效中：顯示空狀態與「建立入住點交」按鈕', () => {
    const html = render(ready());
    expect(html).toContain(INSPECTION_TEXT.emptyTitle);
    expect(hasButton(html, INSPECTION_TEXT.createButton)).toBe(true);
  });

  it('案件還沒生效：不顯示按鈕，說明案件必須在生效中', () => {
    const html = render(ready(), { caseState: 'signing' });
    expect(hasButton(html, INSPECTION_TEXT.createButton)).toBe(false);
    expect(html).toContain(INSPECTION_ERROR_TEXT.wrong_state);
  });

  it('委託管理案件：不顯示按鈕，說明沒有承租人', () => {
    const html = render(ready(), { caseKind: 'management' });
    expect(hasButton(html, INSPECTION_TEXT.createButton)).toBe(false);
    expect(html).toContain(INSPECTION_ERROR_TEXT.not_applicable);
  });

  it('包租與轉租案件和租賃案件一樣能建立', () => {
    expect(hasButton(render(ready(), { caseKind: 'master_lease' }), INSPECTION_TEXT.createButton)).toBe(true);
    expect(hasButton(render(ready(), { caseKind: 'sublease' }), INSPECTION_TEXT.createButton)).toBe(true);
  });

  it('唯讀（屋主）：不顯示按鈕，只說出租人還沒有建立', () => {
    const html = render(ready(), { canWrite: false });
    expect(hasButton(html, INSPECTION_TEXT.createButton)).toBe(false);
    expect(html).toContain(INSPECTION_TEXT.readOnlyEmpty);
  });

  it('按下去後伺服器回 no_completed_contract：顯示原因，按鈕還在，可以再試', () => {
    const html = render(ready(), { createFailure: { code: 'no_completed_contract', message: '合約尚未完成簽署，還不能建立入住點交' } });
    expect(html).toContain('合約尚未完成簽署');
    expect(hasButton(html, INSPECTION_TEXT.createButton)).toBe(true);
  });

  it('按下去後伺服器回不可再試的碼：按鈕消失，改顯示碼對應的文字', () => {
    const html = render(ready(), { createFailure: { code: 'equipment_too_large', message: '伺服器訊息' } });
    expect(hasButton(html, INSPECTION_TEXT.createButton)).toBe(false);
    expect(html).toContain(INSPECTION_ERROR_TEXT.equipment_too_large);
  });
});

describe('草稿', () => {
  const html = render(ready(view('draft')));

  it('表單有點交日期、三個度數欄位，每個欄位都有 label', () => {
    expect(html).toContain(INSPECTION_TEXT.inspectedOn);
    expect(html).toContain('電表度數');
    expect(html).toContain('瓦斯表度數');
    expect(html).toContain('水表度數（選填）');
    expect(html).toMatch(/<label for="[^"]+-inspectedOn"/);
    expect(html).toMatch(/<label for="[^"]+-electricity"/);
  });

  it('度數用 inputMode decimal，不用 type=number', () => {
    expect(html).toContain('inputMode="decimal"');
    expect(html).not.toContain('type="number"');
  });

  it('設備逐列顯示名稱、數量、修繕責任，各有狀態與備註欄', () => {
    expect(html).toContain('冷氣');
    expect(html).toContain('熱水器');
    expect(html).toContain('數量 2');
    expect(html).toMatch(/aria-labelledby="[^"]+-row-0-name [^"]+-row-0-condition-label"/);
  });

  it('照片上傳只收 JPEG 與 PNG，並顯示上限', () => {
    expect(html).toContain('accept="image/jpeg,image/png"');
    expect(html).toContain(INSPECTION_TEXT.photoRule);
  });

  it('有儲存草稿與送出兩個按鈕，送出是 primary', () => {
    expect(hasButton(html, INSPECTION_TEXT.saveDraft)).toBe(true);
    expect(html).toMatch(/ant-btn-primary[^>]*><span>送 ?出<\/span>/);
  });

  it('草稿狀態沒有補充紀錄表單與承租人確認區', () => {
    expect(html).not.toContain(INSPECTION_TEXT.supplementTitle);
    expect(html).not.toContain(INSPECTION_TEXT.confirmationsTitle);
  });

  it('草稿裡的照片有替代文字與刪除鈕：有說明用說明，沒有用「點交照片」加序號', () => {
    const withPhotos = render(ready(view('draft', { photos: [photo('PH1', { caption: '客廳北面牆' }), photo('PH2')] })));
    expect(withPhotos).toContain('alt="客廳北面牆"');
    expect(withPhotos).toContain('alt="點交照片 2"');
    expect(withPhotos).toContain('aria-label="刪除照片：客廳北面牆"');
  });

  it('唯讀的人看到草稿：顯示出租人還在填寫，沒有表單與按鈕', () => {
    const readOnly = render(ready(view('draft')), { canWrite: false });
    expect(readOnly).toContain(INSPECTION_TEXT.readOnlyDraft);
    expect(hasButton(readOnly, INSPECTION_TEXT.saveDraft)).toBe(false);
    expect(readOnly).not.toContain('<input');
  });
});

describe('待承租人確認', () => {
  const pending = view('pending_lessee_confirmation', {
    confirmations: [{ partyId: 'P-LESSEE', partyName: '王承租', relation: 'lessee', confirmedAt: '2026-11-29T02:30:00.000Z', method: 'link', recordedByName: null }],
    progress: { requiredCount: 2, confirmedCount: 1 },
  });
  const html = render(ready(pending));

  it('顯示「待承租人確認」與「等待承租人確認」', () => {
    expect(html).toContain('待承租人確認');
    expect(html).toContain(INSPECTION_TEXT.waitingTitle);
  });

  it('逐位顯示承租人的確認狀態：已確認與尚未確認', () => {
    expect(html).toContain('王承租');
    expect(html).toContain('林共同');
    expect(html).toContain('已確認 1 位，共需 2 位');
    expect(html).toContain(INSPECTION_TEXT.confirmationPending);
  });

  it('內容唯讀：沒有輸入框，沒有儲存草稿與送出按鈕', () => {
    expect(html).not.toContain('name="inspectedOn"');
    expect(html).not.toContain('name="electricity"');
    expect(html).not.toContain('name="row-0-condition"');
    expect(hasButton(html, INSPECTION_TEXT.saveDraft)).toBe(false);
    expect(hasButton(html, INSPECTION_TEXT.submit)).toBe(false);
    expect(html).toContain('客廳牆面有一處舊的水漬');
    expect(html).toContain('1234.5 度');
  });

  it('不提供代為確認的按鈕，也沒有任何自動確認的說法', () => {
    expect(html).not.toMatch(/<button[^>]*>[^<]*<span>[^<]*確認/);
    expect(html).not.toContain('視為');
    expect(html).not.toMatch(/\d+\s*天後/);
    expect(html).not.toContain('逾期');
  });

  it('出租人能新增補充紀錄：說明文字加最多三張照片', () => {
    expect(html).toContain(INSPECTION_TEXT.supplementTitle);
    expect(html).toContain(INSPECTION_TEXT.supplementPhotoRule);
  });

  it('唯讀（屋主）看得到內容，看不到補充紀錄表單', () => {
    const readOnly = render(ready(pending), { canWrite: false });
    expect(readOnly).toContain(INSPECTION_TEXT.waitingTitle);
    expect(readOnly).not.toContain(INSPECTION_TEXT.supplementTitle);
  });
});

describe('已確認與補充紀錄', () => {
  const supplements: InspectionSupplement[] = [
    { id: 'S1', recordId: REC_ID, authorSide: 'lessor_side', authorName: '陳出租', stance: 'note', body: '補拍冷氣室外機', createdAt: '2026-11-29T04:00:00.000Z' },
    { id: 'S2', recordId: REC_ID, authorSide: 'lessee_side', authorName: '王承租', stance: 'disagree', body: '熱水器的水垢比紀錄嚴重', createdAt: '2026-11-29T05:00:00.000Z' },
  ];
  const confirmed = view('confirmed', {
    supplements,
    photos: [photo('PH9', { supplementId: 'S1', caption: '室外機' }), photo('PH1', { caption: '客廳' })],
    confirmations: [
      { partyId: 'P-LESSEE', partyName: '王承租', relation: 'lessee', confirmedAt: '2026-11-29T02:30:00.000Z', method: 'link', recordedByName: null },
      { partyId: 'P-CO', partyName: '林共同', relation: 'co_lessee', confirmedAt: '2026-11-29T03:00:00.000Z', method: 'link', recordedByName: null },
    ],
    progress: { requiredCount: 2, confirmedCount: 2 },
  });
  const html = render(ready(confirmed));

  it('顯示已確認與確認時間，每位承租人都是已確認', () => {
    expect(html).toContain(INSPECTION_TEXT.confirmedTitle);
    expect(html).not.toContain(INSPECTION_TEXT.confirmationPending);
  });

  it('補充紀錄列表標明是出租人或承租人，承租人的不同意另外標出', () => {
    expect(html).toContain('補拍冷氣室外機');
    expect(html).toContain('熱水器的水垢比紀錄嚴重');
    expect(html).toContain('>出租人<');
    expect(html).toContain('>承租人<');
    expect(html).toContain('>不同意<');
  });

  it('補充紀錄的照片放在那一筆底下，紀錄本身的照片放在照片區', () => {
    expect(html).toContain('alt="室外機"');
    expect(html).toContain('alt="客廳"');
    expect(html).toContain(`/api/cases/${CASE_ID}/inspections/${REC_ID}/photos/PH9`);
  });

  it('已確認的內容沒有刪除照片按鈕，也不能再編輯', () => {
    expect(html).not.toContain(INSPECTION_TEXT.photoRemove);
    expect(hasButton(html, INSPECTION_TEXT.saveDraft)).toBe(false);
  });

  it('沒有補充紀錄時顯示空說明', () => {
    expect(render(ready(view('confirmed')))).toContain(INSPECTION_TEXT.supplementsEmpty);
  });
});

describe('點交證明區塊（MIL-138 畫面段）：入住點交也放，條件是點交紀錄已確認而且案件有點交證明', () => {
  const certificateHeading = `>${CERTIFICATE_TEXT.title}<`;
  it.each([
    ['租賃代管', { caseKind: 'lease', businessType: 'managed' }],
    ['包租', { caseKind: 'master_lease', businessType: null }],
    ['轉租', { caseKind: 'sublease', businessType: null }],
  ])('%s案件的入住點交已確認：顯示區塊，不看案件狀態', (_name, kind) => {
    expect(render(ready(view('confirmed')), kind)).toContain(certificateHeading);
    expect(render(ready(view('confirmed')), { ...kind, caseState: 'settling' })).toContain(certificateHeading);
  });

  it('租賃自管案件：沒有區塊，也沒有按鈕', () => {
    const html = render(ready(view('confirmed')), { caseKind: 'lease', businessType: 'self_managed' });
    expect(html).not.toContain(certificateHeading);
    expect(html).not.toContain(CERTIFICATE_TEXT.generate);
  });

  it('沒有業務類型的租賃案件：不猜，沒有區塊', () => {
    expect(render(ready(view('confirmed')), { caseKind: 'lease', businessType: null })).not.toContain(certificateHeading);
  });

  it('點交紀錄還沒確認：沒有區塊', () => {
    const managed = { caseKind: 'lease', businessType: 'managed' };
    expect(render(ready(view('pending_lessee_confirmation')), managed)).not.toContain(certificateHeading);
    expect(render(ready(view('draft')), managed)).not.toContain(certificateHeading);
  });
});

describe('退租點交不顯示', () => {
  it('只有退租點交時，入住點交分頁顯示空狀態', () => {
    const moveOut = view('draft');
    moveOut.record.kind = 'move_out';
    expect(render(ready(moveOut))).toContain(INSPECTION_TEXT.emptyTitle);
  });
});
