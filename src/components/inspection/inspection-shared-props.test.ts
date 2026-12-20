// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InspectionDemandNotice, InspectionView } from '@/lib/inspection-records/types';
import { INSPECTION_TEXT, MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import { CASE_ID, MOVE_IN_ID, view as tenantView } from '@/components/tenant/tenant-inspection-fixtures';
import DemandNoticeList from './DemandNoticeList';
import InspectionPhotoGrid from './InspectionPhotoGrid';
import InspectionReadView, { type ConfirmationRow } from './InspectionReadView';
import InspectionSupplementForm from './InspectionSupplementForm';
import { addSupplement, photoUrl } from './inspection-api';

// 共用元件加了選用 prop 之後，業者端的行為不變（MIL-141 畫面段 B 決定 10）。
// 不傳新 prop 時：照片網址是 /api/cases、確認進度從案件成員推、補充紀錄送到業者端的路徑、沒有「不同意」的勾選。
// 傳了新 prop 時：照片網址、確認進度、送出函式、不同意的勾選都用呼叫端給的（承租人端的用法）。

const ROOT = `/api/cases/${CASE_ID}/inspections/${MOVE_IN_ID}`;

const members = [
  { partyId: 'P-LESSEE', displayName: '王承租', relation: 'lessee' as const, validUntil: null },
  { partyId: 'P-CO', displayName: '林共同', relation: 'co_lessee' as const, validUntil: null },
  { partyId: 'P-LESSOR', displayName: '陳出租', relation: 'lessor' as const, validUntil: null },
];

const NOTICE: InspectionDemandNotice = {
  id: 'N1',
  recordId: MOVE_IN_ID,
  noticedOn: '2026-11-20',
  deadlineOn: '2026-11-27',
  method: 'registered_letter',
  content: '請於期限前會同點交',
  recordedByName: '陳出租',
  createdAt: '2026-11-20T02:00:00.000Z',
};

/** 業者端的 InspectionView：有 party ID 與記錄人姓名。 */
function orgView(): InspectionView {
  const t = tenantView({ extra: { photos: [{ id: 'PH1', recordId: MOVE_IN_ID, supplementId: null, rowNo: null, caption: '', fileName: 'a.jpg', contentType: 'image/jpeg', byteSize: 3, createdAt: '2026-11-29T01:30:00.000Z' }] } });
  return {
    ...t,
    record: { ...t.record, rows: t.record.rows.map(({ current: _current, ...r }) => (void _current, { ...r, movableId: `MV${r.rowNo}`, provider: 'host' as const })), createdByPartyId: 'P-LESSOR' },
    confirmations: [{ partyId: 'P-LESSEE', partyName: '王承租', relation: 'lessee', confirmedAt: '2026-11-29T04:00:00.000Z', method: 'link', recordedByName: null }],
    progress: { requiredCount: 2, confirmedCount: 1 },
    demand: { notices: [NOTICE], latestDeadlineOn: '2026-11-27', deadlinePassed: true, canDeemCompleted: false },
  };
}

const withApp = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(AntApp, null, node));

describe('InspectionReadView：不傳新 prop 時與原本相同', () => {
  const html = withApp(createElement(InspectionReadView, { caseId: CASE_ID, view: { ...orgView(), record: { ...orgView().record, kind: 'move_out' } }, members }));

  it('照片網址是業者端的 /api/cases', () => {
    expect(html).toContain(`${ROOT}/photos/PH1`);
    expect(html).not.toContain('/api/tenant/');
  });

  it('確認進度從案件成員推：已確認的人加尚未確認的人，附關係，沒有「你」', () => {
    expect(html).toContain('王承租（承租人）');
    expect(html).toContain('林共同（共同承租人）');
    expect(html).toContain(INSPECTION_TEXT.confirmationPending);
    expect(html).not.toContain('>你<');
  });

  it('等待說明是業者端的文字', () => {
    expect(html).toContain(INSPECTION_TEXT.waitingDetail);
  });

  it('催告列表顯示記錄人姓名', () => {
    expect(html).toContain(`${MOVE_OUT_TEXT.demandRecordedBy}`);
    expect(html).toContain('陳出租');
  });
});

describe('InspectionReadView：傳新 prop 時用呼叫端給的', () => {
  const rows: ConfirmationRow[] = [
    { key: 'a', name: '王承租', relation: 'lessee', confirmedAt: '2026-11-29T04:00:00.000Z', isMe: true },
    { key: 'b', name: '其他承租人', relation: null, confirmedAt: null },
  ];
  const html = withApp(
    createElement(InspectionReadView, {
      caseId: CASE_ID,
      view: orgView(),
      confirmationRows: rows,
      photoSrc: (inspectionId: string, photoId: string) => `/custom/${inspectionId}/${photoId}`,
      waitingDetail: '換掉的說明',
    }),
  );

  it('照片網址用 photoSrc', () => {
    expect(html).toContain(`/custom/${MOVE_IN_ID}/PH1`);
    expect(html).not.toContain('/api/cases/');
  });

  it('確認進度用 confirmationRows，不看 members，我那一列標「你」，不知道關係的只寫名字', () => {
    expect(html).toContain('王承租（承租人）');
    expect(html).toContain('>你<');
    expect(html).toContain('其他承租人');
    expect(html).not.toContain('林共同');
  });

  it('等待說明用 waitingDetail', () => {
    expect(html).toContain('換掉的說明');
    expect(html).not.toContain(INSPECTION_TEXT.waitingDetail);
  });
});

describe('InspectionPhotoGrid', () => {
  const photos = [{ id: 'PH1', caption: '冷氣', rowNo: null }];

  it('預設網址是業者端的路徑', () => {
    const html = renderToStaticMarkup(createElement(InspectionPhotoGrid, { caseId: CASE_ID, inspectionId: MOVE_IN_ID, photos }));
    expect(html).toContain(`${ROOT}/photos/PH1`);
  });

  it('photoSrc 換掉網址；沒有刪除鈕', () => {
    const html = renderToStaticMarkup(createElement(InspectionPhotoGrid, { caseId: CASE_ID, inspectionId: MOVE_IN_ID, photos, photoSrc: (id: string) => `/x/${id}` }));
    expect(html).toContain('/x/PH1');
    expect(html).not.toContain(INSPECTION_TEXT.photoRemove);
  });
});

describe('DemandNoticeList', () => {
  const render = (notice: Parameters<typeof DemandNoticeList>[0]['notices'][number]) => renderToStaticMarkup(createElement(DemandNoticeList, { notices: [notice], titleId: 't' }));

  it('有記錄人姓名時顯示（業者端）', () => {
    expect(render(NOTICE)).toContain(`${MOVE_OUT_TEXT.demandRecordedBy}`);
  });

  it('沒有記錄人姓名時不顯示那一段（承租人端），內容與時間仍在', () => {
    const tenantNotice = { id: NOTICE.id, recordId: NOTICE.recordId, noticedOn: NOTICE.noticedOn, deadlineOn: NOTICE.deadlineOn, method: NOTICE.method, content: NOTICE.content, createdAt: NOTICE.createdAt };
    const html = render(tenantNotice);
    expect(html).not.toContain(MOVE_OUT_TEXT.demandRecordedBy);
    expect(html).toContain('請於期限前會同點交');
    expect(html).toContain('2026');
  });
});

describe('InspectionSupplementForm', () => {
  const base = { caseId: CASE_ID, inspectionId: MOVE_IN_ID, onAdded: async () => undefined };

  it('不傳 disagree：沒有「不同意」的勾選（業者端）', () => {
    const html = withApp(createElement(InspectionSupplementForm, base));
    expect(html).toContain(INSPECTION_TEXT.supplementTitle);
    expect(html).not.toContain('type="checkbox"');
  });

  it('傳 disagree：勾選與說明都在，說明與勾選用 aria-describedby 關聯', () => {
    const html = withApp(createElement(InspectionSupplementForm, { ...base, disagree: { label: '我不同意', hint: '業者會收到通知' } }));
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('我不同意');
    expect(html).toContain('業者會收到通知');
    expect(html).toMatch(/aria-describedby="[^"]*-disagree-hint"/);
  });
});

describe('inspection-api：預設行為不變', () => {
  afterEach(() => vi.unstubAllGlobals());

  function mockFetch() {
    const fn = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: {} }), { status: 201, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fn);
    return fn;
  }

  it('photoUrl 預設是 /api/cases，第四個參數換根路徑', () => {
    expect(photoUrl(CASE_ID, MOVE_IN_ID, 'PH1')).toBe(`${ROOT}/photos/PH1`);
    expect(photoUrl(CASE_ID, MOVE_IN_ID, 'PH1', '/api/tenant/cases')).toBe(`/api/tenant/cases/${CASE_ID}/inspections/${MOVE_IN_ID}/photos/PH1`);
  });

  it('addSupplement 預設：送到 /api/cases，JSON 本文只有 body，沒有 stance 欄位', async () => {
    const fn = mockFetch();
    await addSupplement(CASE_ID, MOVE_IN_ID, '說明', []);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${ROOT}/supplements`);
    expect(init.body).toBe(JSON.stringify({ body: '說明' }));
  });

  it('addSupplement 預設：multipart 沒有 stance 欄位', async () => {
    const fn = mockFetch();
    await addSupplement(CASE_ID, MOVE_IN_ID, '說明', [new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' })]);
    const form = (fn.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
    expect(form.has('stance')).toBe(false);
    expect(form.getAll('photo')).toHaveLength(1);
  });
});
