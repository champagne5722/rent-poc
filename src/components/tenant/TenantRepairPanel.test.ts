// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it } from 'vitest';
import { REPAIR_FORWARDED_NOTE } from '@/lib/labels/repair-labels';
import { TENANT_REPAIR_TEXT } from '@/lib/labels/tenant-repair-labels';
import type { TenantRepairPhoto, TenantRepairRecord, TenantRepairView } from '@/lib/tenant';
import { annexOptions } from '@/components/repairs/RepairCreateForm';
import TenantRepairReportForm from './TenantRepairReportForm';
import { canTenantReport, TenantRepairPanelBody, type TenantRepairLoad, type TenantRepairPanelBodyProps } from './TenantRepairPanel';

// 承租人端修繕分頁的畫面（MIL-141、MIL-140）：列表、空狀態、唯讀、報修表單、照片超過 3 張的提示。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。互動邏輯在 tenant-repair-api.test.ts。

const CASE_ID = '01HZ0000000000000000000001';
const REPAIR_ID = '01HZ0000000000000000000020';

function record(extra: Partial<TenantRepairRecord> = {}): TenantRepairRecord {
  return {
    id: REPAIR_ID,
    caseId: CASE_ID,
    kind: 'repair',
    relatedRecordId: null,
    state: 'reported',
    reporterName: '王承租',
    reporterRelation: 'lessee',
    reportedByMe: true,
    reportChannel: 'platform',
    reportedOn: '2026-11-20',
    location: '浴室',
    description: '浴室水龍頭漏水，已經滴了三天',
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
    handlerName: null,
    startedAt: null,
    completedOn: null,
    repairedBy: '',
    cost: null,
    payer: null,
    advancedBy: null,
    settlementMethod: null,
    settlementOn: null,
    completedAt: null,
    cancelReason: '',
    cancelledAt: null,
    createdAt: '2026-11-20T01:00:00.000Z',
    updatedAt: null,
    ...extra,
  };
}

const photo = (id: string, caption = ''): TenantRepairPhoto => ({ id, recordId: REPAIR_ID, caption, fileName: `${id}.jpg`, contentType: 'image/jpeg', byteSize: 1000, createdAt: '2026-11-20T02:00:00.000Z' });
const view = (extra: Partial<TenantRepairRecord> = {}, photos: TenantRepairPhoto[] = []): TenantRepairView => ({ record: record(extra), photos });

const app = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(AntApp, null, child));
const ready = (views: TenantRepairView[]): TenantRepairLoad => ({ status: 'ready', views });

function renderPanel(load: TenantRepairLoad, props: Partial<TenantRepairPanelBodyProps> = {}): string {
  const base: TenantRepairPanelBodyProps = {
    caseId: CASE_ID,
    caseState: 'active',
    readOnly: false,
    load,
    formOpen: false,
    onFormOpen: () => undefined,
    onReload: async () => undefined,
  };
  return app(createElement(TenantRepairPanelBody, { ...base, ...props }));
}

const hasButton = (html: string, text: string): boolean => new RegExp(`<button[^>]*>(<span>)?${text.split('').join(' ?')}(</span>)?</button>`).test(html);

describe('載入與讀不到', () => {
  it('載入中用 progress，不用 live region', () => {
    const html = renderPanel({ status: 'loading' });
    expect(html).toContain('<progress');
    expect(html).toContain(`aria-label="${TENANT_REPAIR_TEXT.loading}"`);
    expect(html).not.toContain('aria-live');
  });

  it('讀不到時寫固定文字，沒有報修入口', () => {
    const html = renderPanel({ status: 'unavailable' });
    expect(html).toContain(TENANT_REPAIR_TEXT.loadFailed);
    expect(hasButton(html, TENANT_REPAIR_TEXT.reportButton)).toBe(false);
  });
});

describe('空狀態', () => {
  it('營運中沒有紀錄：用既有的空狀態元件，寫怎麼報修，有報修入口', () => {
    const html = renderPanel(ready([]));
    expect(html).toContain('ant-empty');
    expect(html).toContain(TENANT_REPAIR_TEXT.emptyTitle);
    expect(html).toContain(TENANT_REPAIR_TEXT.emptyDetail);
    expect(hasButton(html, TENANT_REPAIR_TEXT.reportButton)).toBe(true);
  });

  it('結案後沒有紀錄：不叫人去報修', () => {
    const html = renderPanel(ready([]), { caseState: 'closed', readOnly: true });
    expect(html).toContain(TENANT_REPAIR_TEXT.emptyTitle);
    expect(html).toContain(TENANT_REPAIR_TEXT.readOnlyEmpty);
    expect(html).not.toContain(TENANT_REPAIR_TEXT.emptyDetail);
  });
});

describe('列表', () => {
  it('每筆有狀態、報修日、內容、部位與我報的標示，新的在前（照伺服器順序）', () => {
    const html = renderPanel(
      ready([
        view({ id: 'R2', description: '冷氣不冷', location: '客廳', reportedOn: '2026-11-25', state: 'in_progress', reportedByMe: false, reporterName: '林共同', reporterRelation: 'co_lessee' }),
        view({ id: 'R1' }),
      ]),
    );
    expect(html).toContain(`aria-label="${TENANT_REPAIR_TEXT.listTitle}"`);
    expect(html.indexOf('冷氣不冷')).toBeLessThan(html.indexOf('浴室水龍頭漏水'));
    expect(html).toContain('處理中');
    expect(html).toContain('已報修');
    expect(html).toContain('2026-11-25');
    expect(html).toContain('客廳');
    // 只有自己報的那一筆有標示，另一筆顯示報修人的名字
    expect(html.split(TENANT_REPAIR_TEXT.mineTag)).toHaveLength(2);
    expect(html).toContain('林共同（共同承租人）');
  });

  it('出租人的回應與責任依據：有填才顯示，沒填寫「還沒有回應」', () => {
    const empty = renderPanel(ready([view()]));
    expect(empty).toContain(TENANT_REPAIR_TEXT.processEmpty);
    const responded = renderPanel(ready([view({ lessorRespondedOn: '2026-11-22', lessorResponse: '已請師傅週五到府', liabilityBasis: 'contract_term' })]));
    expect(responded).toContain('已請師傅週五到府');
    expect(responded).toContain('2026-11-22');
    expect(responded).toContain('合約條款');
    expect(responded).toContain(TENANT_REPAIR_TEXT.processNote);
    expect(responded).not.toContain(TENANT_REPAIR_TEXT.processEmpty);
  });

  it('費用與付款方：伺服器濾掉時不顯示，付款方是承租人時顯示', () => {
    const hidden = renderPanel(ready([view({ state: 'completed', completedOn: '2026-11-28', repairedBy: '甲水電' })]));
    expect(hidden).toContain(TENANT_REPAIR_TEXT.completionTitle);
    expect(hidden).toContain('甲水電');
    expect(hidden).not.toContain('費用');
    expect(hidden).not.toContain('付款方');
    const shown = renderPanel(ready([view({ state: 'completed', completedOn: '2026-11-28', cost: 1500, payer: 'lessee' })]));
    expect(shown).toContain('1,500');
    expect(shown).toContain('付款方');
  });

  it('已取消的紀錄顯示取消原因，沒填寫「沒有填原因」', () => {
    expect(renderPanel(ready([view({ state: 'cancelled', cancelReason: '重複報修' })]))).toContain('重複報修');
    expect(renderPanel(ready([view({ state: 'cancelled' })]))).toContain(TENANT_REPAIR_TEXT.noCancelReason);
  });

  it('「已轉知屋主」的紀錄用自己的標籤與說明，沒有照片區', () => {
    const html = renderPanel(ready([view({ kind: 'forwarded_to_owner', reportedByMe: false, reporterName: '代管業者', reporterRelation: 'host' }, [photo('PH1')])]));
    expect(html).toContain('已轉知屋主');
    expect(html).toContain(REPAIR_FORWARDED_NOTE);
    expect(html).not.toContain('/photos/PH1');
  });

  it('照片用承租人端的網址與替代文字', () => {
    const html = renderPanel(ready([view({}, [photo('PH1', '水龍頭滴水'), photo('PH2')])]));
    expect(html).toContain(`src="/api/tenant/cases/${CASE_ID}/repairs/${REPAIR_ID}/photos/PH1"`);
    expect(html).toContain('alt="水龍頭滴水"');
    expect(html).toContain(`alt="${TENANT_REPAIR_TEXT.imageOf(2)}"`);
    expect(html).not.toContain('/api/cases/');
  });

  it('畫面沒有 party ID、內部備註與主辦組織的控制項', () => {
    const html = renderPanel(ready([view({ state: 'in_progress', handlerName: '業務小張', startedAt: '2026-11-21T01:00:00.000Z' })]));
    expect(html).toContain('業務小張');
    expect(html).not.toContain('內部備註');
    expect(html).not.toContain('P-');
    for (const text of ['開始處理', '登錄修繕', '取消這筆紀錄']) expect(hasButton(html, text)).toBe(false);
  });
});

describe('報修入口與唯讀', () => {
  it('營運中（active、move_out、settling）有入口與說明', () => {
    for (const caseState of ['active', 'move_out', 'settling']) {
      const html = renderPanel(ready([view()]), { caseState });
      expect(hasButton(html, TENANT_REPAIR_TEXT.reportButton)).toBe(true);
      expect(html).toContain(TENANT_REPAIR_TEXT.reportHint);
    }
  });

  it('結案後入口隱藏並標示唯讀，紀錄仍然能讀', () => {
    for (const caseState of ['closed', 'aborted', 'terminated', 'expired']) {
      const html = renderPanel(ready([view()]), { caseState, readOnly: true, formOpen: true });
      expect(hasButton(html, TENANT_REPAIR_TEXT.reportButton)).toBe(false);
      expect(html).not.toContain(`aria-label="${TENANT_REPAIR_TEXT.reportTitle}"`);
      expect(html).toContain(TENANT_REPAIR_TEXT.readOnlyNotice);
      expect(html).toContain('浴室水龍頭漏水');
    }
  });

  it('案件還沒開始（draft、signing）也沒有入口，說明不是唯讀', () => {
    for (const caseState of ['draft', 'signing']) {
      const html = renderPanel(ready([]), { caseState });
      expect(hasButton(html, TENANT_REPAIR_TEXT.reportButton)).toBe(false);
      expect(html).toContain(TENANT_REPAIR_TEXT.notOpenNotice);
    }
  });

  it('canTenantReport：營運狀態且沒有唯讀才能報修', () => {
    expect(canTenantReport('active', false)).toBe(true);
    expect(canTenantReport('active', true)).toBe(false);
    expect(canTenantReport('closed', false)).toBe(false);
    expect(canTenantReport('draft', false)).toBe(false);
  });

  it('按下「我要報修」後顯示表單，按鈕收起', () => {
    const html = renderPanel(ready([]), { formOpen: true });
    expect(html).toContain(`aria-label="${TENANT_REPAIR_TEXT.reportTitle}"`);
    expect(html).toContain(TENANT_REPAIR_TEXT.fieldDescription);
    expect(hasButton(html, TENANT_REPAIR_TEXT.reportButton)).toBe(false);
  });
});

describe('報修表單', () => {
  const html = app(createElement(TenantRepairReportForm, { caseId: CASE_ID, annexRows: [], onDone: async () => undefined, onCancel: () => undefined }));

  it('內容必填，部位選填，照片選填，每個欄位有看得見的 label', () => {
    expect(html).toContain(`${TENANT_REPAIR_TEXT.fieldDescription}（必填）`);
    expect(html).toContain(TENANT_REPAIR_TEXT.fieldLocation);
    expect(html).toContain(TENANT_REPAIR_TEXT.fieldPhoto);
    for (const name of ['description', 'location', 'photo']) expect(html).toContain(`name="${name}"`);
    expect((html.match(/<label /g) ?? []).length).toBe(3);
  });

  it('沒有報修人、管道與報修日的欄位；合約沒有設備附件時也沒有對應設備', () => {
    for (const name of ['channel', 'reportedOn', 'reporterPartyId', 'annexRowNo']) expect(html).not.toContain(`-${name}"`);
    expect(html).not.toContain('對應設備');
    expect(html).not.toContain('報修管道');
  });

  it('合約有設備附件時能選壞掉的是哪一列，顯示名稱、數量與修繕責任', () => {
    const rows = [{ rowNo: 1, name: '冷氣', quantity: 2, repair: 'landlord' as const, note: '' }];
    const out = app(createElement(TenantRepairReportForm, { caseId: CASE_ID, annexRows: rows, onDone: async () => undefined, onCancel: () => undefined }));
    expect(out).toContain(TENANT_REPAIR_TEXT.fieldAnnexRow);
    expect(out).toMatch(/id="[^"]*-annexRowNo"/);
    expect(annexOptions(rows)).toEqual([{ value: '1', label: expect.stringMatching(/^冷氣，數量 2，修繕責任：/) }]);
  });

  it('照片：最多 3 張、10 MB、JPEG 與 PNG，寫明送出後不能補照片，上傳欄位限制類型並允許多選', () => {
    expect(html).toContain(TENANT_REPAIR_TEXT.photoRule);
    expect(TENANT_REPAIR_TEXT.photoRule).toContain('最多 3 張');
    expect(TENANT_REPAIR_TEXT.photoRule).toContain('10 MB');
    expect(TENANT_REPAIR_TEXT.photoRule).toContain('不能補照片');
    expect(html).toContain('type="file"');
    expect(html).toContain('accept="image/jpeg,image/png"');
    expect(html).toContain('multiple');
  });

  it('送出鈕是原生的 submit，表單關閉瀏覽器內建驗證，初始沒有錯誤文字', () => {
    expect(html).toMatch(/<button[^>]*type="submit"/);
    expect(html).toContain('noValidate');
    expect(html).not.toContain(TENANT_REPAIR_TEXT.descriptionRequired);
    expect(html).not.toContain('aria-invalid');
  });
});

describe('檔案規則', () => {
  const cssSource = readFileSync(new URL('./tenant-repairs.module.css', import.meta.url), 'utf8');
  const sources = ['TenantRepairPanel.tsx', 'TenantRepairList.tsx', 'TenantRepairReportForm.tsx'].map((f) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'));

  it('不寫 inline style，CSS 沒有寫死的寬度、色碼與 !important', () => {
    for (const source of sources) expect(source).not.toMatch(/style=\{\{/);
    expect(cssSource).not.toMatch(/(?:^|[^-])(?:width|height)\s*:\s*\d/m);
    expect(cssSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(cssSource).not.toContain('!important');
    expect(cssSource).not.toMatch(/\.ant-/);
  });
});
