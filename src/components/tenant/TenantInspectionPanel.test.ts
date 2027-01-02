// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import type { HandoverComparison } from '@/lib/tenancy-records/compare';
import { INSPECTION_TEXT, MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import { EXTERNAL_COMPLETION_TEXT } from '@/lib/labels/inspection-external-completion-labels';
import { TENANT_INSPECTION_TEXT } from '@/lib/labels/tenant-inspection-labels';
import type { TenantCaseDetail } from '@/lib/tenant/types';
import type { TenantInspectionTabData } from '@/lib/tenant/inspection-tab';
import TenantCertificateLine, { certificateLineText, certificateLineTime } from './TenantCertificateLine';
import { TenantInspectionBody, type TenantInspectionBodyProps } from './TenantInspectionPanel';
import { CASE_ID, CERT_ID, MOVE_IN_ID, MOVE_OUT_ID, certificate, me, other, photo, supplement, view, type ViewOptions, type ViewState } from './tenant-inspection-fixtures';
import { tenantInspectionTab } from './tenant-inspection-tab';

// 承租人的點交分頁（MIL-140、MIL-141 畫面段 B）：沒有點交、待確認、已確認、視為完成、結算中只剩補充、結案唯讀、
// 多位承租人的進度、證明的狀態列、分頁標籤。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。
// 互動邏輯（確認與補充的送出）在 tenant-inspection-api.test.ts 與 src/components/inspection/form-state.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

const COMPARISON: HandoverComparison = {
  rows: [
    { kind: 'unchanged', rowNo: 0, name: '冷氣', condition: '正常' },
    { kind: 'changed', rowNo: 1, name: '熱水器', from: '正常', to: '有水垢' },
  ],
  meters: [{ meter: 'electricity', moveIn: 1000, moveOut: 1234.5, delta: 234.5, status: 'increased' }],
  hasRowDifferences: true,
  counts: { added: 0, missing: 0, changed: 1, unchanged: 1 },
};

function render(props: Partial<TenantInspectionBodyProps> = {}): string {
  const base: TenantInspectionBodyProps = {
    caseId: CASE_ID,
    caseKind: 'lease',
    businessType: 'self_managed',
    caseState: 'active',
    myRelation: 'lessee',
    views: [],
    certificates: [],
    onChanged: async () => undefined,
  };
  return renderToStaticMarkup(createElement(AntApp, null, createElement(TenantInspectionBody, { ...base, ...props })));
}

const moveOut = (state: ViewState = 'pending_lessee_confirmation', opts: Omit<ViewOptions, 'id' | 'kind' | 'state'> = {}) =>
  view({ id: MOVE_OUT_ID, kind: 'move_out', state, ...opts, extra: { comparison: { baseline: 'move_in_record', moveInRecordId: MOVE_IN_ID, comparison: COMPARISON }, ...opts.extra } });

/** 補充紀錄的表單標題。已確認的說明文字也寫「新增補充紀錄」，所以不能只比對文字。 */
const hasSupplementForm = (html: string) => html.includes(`>${INSPECTION_TEXT.supplementTitle}</h3>`);

const confirmButton = (html: string) => /<span>確認(入住|退租)點交紀錄<\/span>/.test(html);

describe('沒有點交', () => {
  it('入住與退租各一區，各自顯示空狀態文字，沒有任何按鈕', () => {
    const html = render();
    expect(html).toContain('入住點交');
    expect(html).toContain('退租點交');
    expect(html).toContain(TENANT_INSPECTION_TEXT.moveInEmpty);
    expect(html).toContain(TENANT_INSPECTION_TEXT.moveOutEmpty);
    expect(confirmButton(html)).toBe(false);
    expect(hasSupplementForm(html)).toBe(false);
  });

  it('只有入住點交時，退租那一區仍是空狀態', () => {
    const html = render({ views: [view()] });
    expect(html).not.toContain(TENANT_INSPECTION_TEXT.moveInEmpty);
    expect(html).toContain(TENANT_INSPECTION_TEXT.moveOutEmpty);
  });
});

describe('待確認', () => {
  const html = render({ views: [view()] });

  it('顯示內容：日期、度數、設備逐列、整體備註', () => {
    expect(html).toContain('2026-11-29');
    expect(html).toContain('1234.5 度');
    expect(html).toContain('冷氣');
    expect(html).toContain('有水垢');
    expect(html).toContain('客廳牆面有一處舊的水漬');
  });

  it('有「確認點交紀錄」按鈕，確認視窗的文字說明確認後不能再改', () => {
    expect(confirmButton(html)).toBe(true);
    expect(TENANT_INSPECTION_TEXT.confirmModalBody).toContain('不能再修改');
  });

  it('等待說明用給承租人的文字，不用業者端「承租人用自己的 email 登入後確認」', () => {
    expect(html).toContain(TENANT_INSPECTION_TEXT.waitingDetail);
    expect(html).not.toContain(INSPECTION_TEXT.waitingDetail);
  });

  it('有補充紀錄表單，含「不同意」的勾選與業者收到通知的說明', () => {
    expect(hasSupplementForm(html)).toBe(true);
    expect(html).toContain(TENANT_INSPECTION_TEXT.disagreeLabel);
    expect(html).toContain(TENANT_INSPECTION_TEXT.disagreeHint);
    expect(TENANT_INSPECTION_TEXT.disagreeHint).toContain('通知');
  });

  it('沒有代為確認、自動確認的說法', () => {
    expect(html).not.toMatch(/代為確認|代確認|自動確認|逾期視為確認/);
  });
});

describe('同一畫面有入住與退租兩份待確認的紀錄', () => {
  const html = render({ views: [view(), moveOut()], caseState: 'move_out' });

  it('兩個確認鈕與兩個補充紀錄的送出鈕，名稱都帶上種類', () => {
    expect(html).toContain('<span>確認入住點交紀錄</span>');
    expect(html).toContain('<span>確認退租點交紀錄</span>');
    expect(html).toContain('aria-label="新增補充紀錄（入住點交）"');
    expect(html).toContain('aria-label="新增補充紀錄（退租點交）"');
  });
});

describe('照片走承租人端的路徑', () => {
  it('紀錄與補充紀錄的照片都指向 /api/tenant/cases，不出現業者端路徑', () => {
    const v = view({ extra: { photos: [photo('PH1'), photo('PH2', { supplementId: 'S1' })], supplements: [supplement('S1')] } });
    const html = render({ views: [v] });
    expect(html).toContain(`/api/tenant/cases/${CASE_ID}/inspections/${MOVE_IN_ID}/photos/PH1`);
    expect(html).toContain(`/api/tenant/cases/${CASE_ID}/inspections/${MOVE_IN_ID}/photos/PH2`);
    expect(html).not.toContain('/api/cases/');
  });
});

describe('補充紀錄的顯示', () => {
  it('標明哪一方，不同意另外標出，列出作者名', () => {
    const v = view({ extra: { supplements: [supplement('S1', { stance: 'disagree', body: '冷氣不是這個型號' }), supplement('S2', { authorSide: 'lessor_side', authorName: '陳出租', body: '已更正' })] } });
    const html = render({ views: [v] });
    expect(html).toContain('冷氣不是這個型號');
    expect(html).toContain('不同意');
    expect(html).toContain('出租人');
    expect(html).toContain('已更正');
  });
});

describe('多位承租人的確認進度', () => {
  it('另一位已確認、我還沒：顯示 1 位已確認、共需 2 位，別人的名字與「你」', () => {
    const html = render({ views: [view({ confirmations: [other()], required: 2 })] });
    expect(html).toContain('已確認');
    expect(html).toContain('1');
    expect(html).toMatch(/已確認[^<]*(<!-- -->)?\s*1(<!-- -->)?\s*位，共需[^<]*(<!-- -->)?\s*2/);
    expect(html).toContain('林共同');
    expect(html).toContain('尚未確認');
    expect(confirmButton(html)).toBe(true);
  });

  it('我已確認、另一位還沒：沒有確認按鈕，說明等其他承租人，補充紀錄仍在，我那一列標「你」', () => {
    const html = render({ views: [view({ confirmations: [me()], required: 2 })] });
    expect(confirmButton(html)).toBe(false);
    expect(html).toContain(TENANT_INSPECTION_TEXT.waitingMineDone);
    expect(html).toContain(TENANT_INSPECTION_TEXT.otherPendingName);
    expect(html).toContain('>你<');
    expect(hasSupplementForm(html)).toBe(true);
  });
});

describe('已確認', () => {
  const v = view({ state: 'confirmed', confirmations: [me()] });

  it('唯讀：沒有確認按鈕，仍有補充紀錄表單', () => {
    const html = render({ views: [v] });
    expect(html).toContain(INSPECTION_TEXT.confirmedTitle);
    expect(confirmButton(html)).toBe(false);
    expect(hasSupplementForm(html)).toBe(true);
  });
});

describe('視為完成', () => {
  const notice = { id: 'N1', recordId: MOVE_OUT_ID, noticedOn: '2026-11-20', deadlineOn: '2026-11-27', method: 'registered_letter' as const, content: '請於期限前會同點交', createdAt: '2026-11-20T02:00:00.000Z' };
  const base = moveOut('deemed_completed', { extra: { demand: { notices: [notice], latestDeadlineOn: '2026-11-27', deadlinePassed: true } } });
  const v = { ...base, record: { ...base.record, deemedNoticeId: 'N1' } };
  const html = render({ views: [v], caseState: 'settling' });

  it('顯示視為完成的標籤與依據的催告，不是承租人確認', () => {
    expect(html).toContain(MOVE_OUT_TEXT.deemedTitle);
    expect(html).toContain(MOVE_OUT_TEXT.deemedBasis);
    expect(html).toContain('2026-11-20');
    expect(html).toContain('2026-11-27');
  });

  it('承租人讀得到對自己的催告：內容與方式，沒有記錄人姓名', () => {
    expect(html).toContain('請於期限前會同點交');
    expect(html).toContain('存證信函');
    expect(html).not.toContain(MOVE_OUT_TEXT.demandRecordedBy);
  });

  it('不能再確認，但仍能用補充紀錄表示不同意', () => {
    expect(confirmButton(html)).toBe(false);
    expect(html).toContain(TENANT_INSPECTION_TEXT.disagreeLabel);
  });
});

describe('退租點交', () => {
  it('顯示與入住點交的逐列對照', () => {
    const html = render({ views: [view(), moveOut()], caseState: 'move_out' });
    expect(html).toContain(MOVE_OUT_TEXT.comparisonTitle);
    expect(html).toContain('熱水器');
    expect(html).toContain(MOVE_OUT_TEXT.comparisonCounts(COMPARISON.counts));
  });

  it('沒有催告時顯示空的催告紀錄', () => {
    expect(render({ views: [moveOut()], caseState: 'move_out' })).toContain(MOVE_OUT_TEXT.demandEmpty);
  });

  it('入住點交沒有逐列對照與催告區', () => {
    const html = render({ views: [view()] });
    expect(html).not.toContain(MOVE_OUT_TEXT.comparisonTitle);
    expect(html).not.toContain(MOVE_OUT_TEXT.demandEmpty);
  });
});

describe('案件在結算中', () => {
  const html = render({ views: [view(), moveOut()], caseState: 'settling' });

  it('補充紀錄的表單仍顯示，確認的入口隱藏，頂端說明原因', () => {
    expect(html).toContain(TENANT_INSPECTION_TEXT.settlingNotice);
    expect(confirmButton(html)).toBe(false);
    expect(hasSupplementForm(html)).toBe(true);
    expect(html).toContain(TENANT_INSPECTION_TEXT.waitingSettling);
  });
});

describe('案件結案後', () => {
  for (const caseState of ['closed', 'aborted', 'terminated', 'expired'] as const) {
    it(`${caseState}：整個分頁唯讀，沒有確認也沒有補充紀錄，仍看得到內容`, () => {
      const html = render({ views: [view({ state: 'confirmed', confirmations: [me()] }), moveOut('pending_lessee_confirmation')], caseState });
      expect(html).toContain(TENANT_INSPECTION_TEXT.closedNotice);
      expect(confirmButton(html)).toBe(false);
      expect(hasSupplementForm(html)).toBe(false);
      expect(html).not.toContain(TENANT_INSPECTION_TEXT.disagreeLabel);
      expect(html).toContain(TENANT_INSPECTION_TEXT.confirmedClosed);
      expect(html).toContain('客廳牆面有一處舊的水漬');
      expect(html).toContain(TENANT_INSPECTION_TEXT.waitingClosed);
    });
  }
});

describe('點交證明的狀態列', () => {
  const confirmedOut = (certificates = [certificate()], businessType: string | null = 'managed', caseKind = 'lease') =>
    render({ views: [moveOut('confirmed', { confirmations: [me()] })], certificates, caseKind, businessType, caseState: 'move_out' });

  it('代管案件的退租點交確認後：顯示證明區塊與狀態', () => {
    const html = confirmedOut();
    expect(html).toContain(`>${TENANT_INSPECTION_TEXT.certificateTitle}<`);
    expect(html).toContain('簽署中');
    expect(html).toContain(TENANT_INSPECTION_TEXT.certificateSigning);
    expect(html).toContain(MOVE_OUT_TEXT.awaitCertificateTitle);
  });

  it('包租與轉租案件也顯示', () => {
    expect(confirmedOut([certificate()], null, 'sublease')).toContain(TENANT_INSPECTION_TEXT.certificateSigning);
    expect(confirmedOut([certificate()], null, 'master_lease')).toContain(TENANT_INSPECTION_TEXT.certificateSigning);
  });

  it('租賃自管案件沒有證明區塊，也沒有等待證明的說法', () => {
    const html = confirmedOut([certificate()], 'self_managed');
    expect(html).not.toContain(`>${TENANT_INSPECTION_TEXT.certificateTitle}<`);
    expect(html).not.toContain(MOVE_OUT_TEXT.awaitCertificateTitle);
  });

  it('出租人還沒送出：說還沒有，沒有下載連結', () => {
    const html = confirmedOut([]);
    expect(html).toContain(TENANT_INSPECTION_TEXT.certificateNone);
    expect(html).not.toContain('signed-pdf');
  });

  it('只有退租點交顯示證明：入住點交確認後不顯示', () => {
    const html = render({ views: [view({ state: 'confirmed', confirmations: [me()] })], certificates: [certificate({ inspectionId: MOVE_IN_ID, kind: 'move_in' })], businessType: 'managed' });
    expect(html).not.toContain(`>${TENANT_INSPECTION_TEXT.certificateTitle}<`);
  });

  it('不放產出、送簽、撤回、放棄的按鈕', () => {
    const html = confirmedOut([certificate({ state: 'completed', completedAt: '2026-12-02T02:00:00.000Z' })]);
    for (const label of ['產出點交證明', '送簽', '撤回', '放棄']) expect(html).not.toContain(`<span>${label}`);
  });
});

describe('證明在系統外完成（MIL-254 畫面段）', () => {
  const EXTERNAL = { completedOn: '2026-11-28', recordedAt: '2026-11-29T03:00:00.000Z' };
  const recorded = (caseState = 'settling') =>
    render({
      views: [moveOut('confirmed', { confirmations: [me()], extra: { certificateExternalCompletion: EXTERNAL } })],
      certificates: [certificate({ state: 'lapsed', lapseReason: 'voided', lapsedAt: '2026-12-03T02:00:00.000Z' })],
      caseKind: 'lease',
      businessType: 'managed',
      caseState: caseState as TenantInspectionBodyProps['caseState'],
    });

  it('顯示「證明在系統外完成」與完成日期', () => {
    const html = recorded();
    expect(html).toContain(`>${TENANT_INSPECTION_TEXT.certificateTitle}<`);
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.title);
    expect(html).toContain(`${EXTERNAL_COMPLETION_TEXT.recordCompletedOn}：2026-11-28`);
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.partyDetail);
  });

  it('不顯示備註、記錄時間與掃描檔，也沒有下載連結', () => {
    const html = recorded();
    expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.recordRecordedAt);
    expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.recordScan);
    expect(html).not.toContain('external-completion');
    expect(html).not.toContain('signed-pdf');
  });

  it('取代原本的證明狀態：不再寫已失效與等待出租人重新產出', () => {
    const html = recorded();
    expect(html).not.toContain(TENANT_INSPECTION_TEXT.certificateLapsed);
    expect(html).not.toContain(TENANT_INSPECTION_TEXT.certificateNone);
  });

  it('沒有記錄時行為不變', () => {
    const html = render({ views: [moveOut('confirmed', { confirmations: [me()] })], certificates: [certificate()], caseKind: 'lease', businessType: 'managed', caseState: 'move_out' });
    expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.title);
    expect(html).toContain(TENANT_INSPECTION_TEXT.certificateSigning);
  });

  it('不寫「視為完成」', () => {
    expect(recorded()).not.toContain('證明視為完成');
  });
});

describe('TenantCertificateLine', () => {
  const line = (c: ReturnType<typeof certificate> | null) =>
    renderToStaticMarkup(createElement(TenantCertificateLine, { caseId: CASE_ID, certificate: c, titleId: 't' }));

  it('簽署完成：狀態「已完成」與已簽 PDF 的下載連結，指向承租人端的 route', () => {
    const html = line(certificate({ state: 'completed', completedAt: '2026-12-02T02:00:00.000Z' }));
    expect(html).toContain('已完成');
    expect(html).toContain(TENANT_INSPECTION_TEXT.certificateCompleted);
    expect(html).toContain(`href="/api/tenant/cases/${CASE_ID}/inspection-certificates/${CERT_ID}/signed-pdf"`);
    expect(html).toContain(TENANT_INSPECTION_TEXT.certificateDownload);
  });

  it('簽署中：沒有下載連結', () => {
    const html = line(certificate());
    expect(html).not.toContain('href=');
    expect(html).toContain(`${TENANT_INSPECTION_TEXT.certificateSentAt}：`);
  });

  it('已失效：寫等待出租人重新產出與失效原因，沒有下載連結', () => {
    const html = line(certificate({ state: 'lapsed', lapseReason: 'declined', lapsedAt: '2026-12-03T02:00:00.000Z' }));
    expect(html).toContain('已失效');
    expect(html).toContain(TENANT_INSPECTION_TEXT.certificateLapsed);
    expect(html).toContain('有簽署人拒簽');
    expect(html).not.toContain('href=');
  });

  it('已完成但讀的人不是這一份的簽署人：寫已完成，沒有下載連結（#1783）', () => {
    const html = line(certificate({ state: 'completed', completedAt: '2026-12-02T02:00:00.000Z', canDownload: false }));
    expect(html).toContain(TENANT_INSPECTION_TEXT.certificateCompleted);
    expect(html).not.toContain('href=');
  });

  it('內容與產出時不一致：不給下載，說明原因', () => {
    const html = line(certificate({ state: 'completed', completedAt: '2026-12-02T02:00:00.000Z', contentIntact: false }));
    expect(html).toContain(TENANT_INSPECTION_TEXT.certificateNotIntact);
    expect(html).not.toContain('href=');
  });

  it('沒有證明：沒有狀態標籤', () => {
    const html = line(null);
    expect(html).toContain(TENANT_INSPECTION_TEXT.certificateNone);
    expect(html).not.toContain('ant-tag');
  });

  it('說明文字與時間的純函式', () => {
    expect(certificateLineText(null)).toBe(TENANT_INSPECTION_TEXT.certificateNone);
    expect(certificateLineText(certificate({ state: 'signing' }))).toBe(TENANT_INSPECTION_TEXT.certificateSigning);
    expect(certificateLineTime(certificate({ state: 'completed', completedAt: 'X' }))).toEqual({ label: TENANT_INSPECTION_TEXT.certificateCompletedAt, at: 'X' });
    expect(certificateLineTime(null)).toBeNull();
  });
});

describe('分頁標籤', () => {
  const detail = { id: CASE_ID, state: 'active', caseKind: 'lease', businessType: 'self_managed', relation: 'lessee' } as unknown as TenantCaseDetail;
  const labelHtml = (data: TenantInspectionTabData, state = 'active') =>
    renderToStaticMarkup(createElement('div', null, tenantInspectionTab({ ...detail, state } as TenantCaseDetail, data).label));

  it('有待自己確認的紀錄：標籤加「待確認」文字', () => {
    const html = labelHtml({ inspections: [view()], certificates: [] });
    expect(html).toContain(TENANT_INSPECTION_TEXT.tabLabel);
    expect(html).toContain(TENANT_INSPECTION_TEXT.tabPendingTag);
  });

  it('我已確認、沒有點交、結算中：沒有待確認', () => {
    expect(labelHtml({ inspections: [view({ confirmations: [me()], required: 2 })], certificates: [] })).not.toContain(TENANT_INSPECTION_TEXT.tabPendingTag);
    expect(labelHtml({ inspections: [], certificates: [] })).not.toContain(TENANT_INSPECTION_TEXT.tabPendingTag);
    expect(labelHtml({ inspections: [view()], certificates: [] }, 'settling')).not.toContain(TENANT_INSPECTION_TEXT.tabPendingTag);
  });

  it('分頁的 key 是 inspections', () => {
    expect(tenantInspectionTab(detail, { inspections: [], certificates: [] }).key).toBe('inspections');
  });
});
