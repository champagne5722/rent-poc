// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RepairListMeta, RepairRecord, RepairView } from '@/lib/repairs/types';
import type { CaseDetailView } from '@/lib/case-detail/view';
import { demoCaseDetail, detailAccountsFor } from '@/lib/demo-seed/mock-data/case-detail';
import { casePanes } from '../case-panes';
import { RepairsBody, type RepairsBodyProps, type RepairsLoad } from './CaseRepairs';

// 新版案件詳情「點交與修繕」頁籤的修繕部分（#1041）：畫什麼、誰能按什麼。網路呼叫的形狀在 repair-api.test.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const meta = (over: Partial<RepairListMeta> = {}): RepairListMeta => ({ canManage: true, canForward: false, canOwnerHandle: false, ...over });

function repair(state: RepairRecord['state'], over: Partial<RepairRecord> = {}): RepairView {
  return {
    record: {
      id: `R-${state}`, caseId: 'C1', kind: 'repair', relatedRecordId: null, rentalUnitId: null, state,
      reporterPartyId: 'P1', reporterName: '李承租', reporterRelation: 'lessee', reportChannel: 'phone', reportedOn: '2026-12-10',
      location: '浴室', description: '水龍頭漏水', annexRow: null, liabilityBasis: null, lessorNotifiedOn: null, lessorNotifiedVia: null,
      demandOn: null, demandVia: null, demandDeadline: null, lessorRespondedOn: null, lessorResponse: '', entryNoticeOn: null,
      impactScope: '', impactFrom: null, impactTo: null, lesseeTerminatedOn: null, handlerPartyId: null, handlerName: null, startedAt: null,
      completedOn: null, repairedBy: '', cost: null, payer: null, advancedBy: null, settlementMethod: null, settlementOn: null, completedAt: null,
      cancelReason: '', cancelledAt: null, createdByPartyId: 'P1', createdAt: '2026-12-10T00:00:00Z', updatedAt: null,
      ...over,
    },
    photos: [], internalNotes: [],
  };
}

const ready = (views: RepairView[], m: RepairListMeta = meta()): RepairsLoad => ({ status: 'ready', views, annexRows: [], meta: m });
const render = (over: Partial<RepairsBodyProps> & { load: RepairsLoad }) =>
  renderToStaticMarkup(createElement(RepairsBody, { caseId: 'C1', caseKind: 'lease', members: [], onReload: async () => undefined, ...over }));

describe('修繕區的狀態與空狀態', () => {
  it('讀取中與讀不到：寫狀態，不畫操作', () => {
    expect(text(render({ load: { status: 'loading' } }))).toContain('正在讀取修繕紀錄');
    const t = text(render({ load: { status: 'unavailable' } }));
    expect(t).toContain('目前無法操作');
    expect(t).not.toContain('登錄修繕');
  });
  it('沒有紀錄、能管理：有「登錄修繕」（代承租人建立，R6）', () => {
    const html = render({ load: ready([]) });
    expect(text(html)).toContain('還沒有修繕紀錄');
    expect(html).toMatch(/<button[^>]*>登錄修繕<\/button>/);
  });
  it('沒有紀錄、唯讀：只說明，沒有按鈕', () => {
    const html = render({ load: ready([], meta({ canManage: false })) });
    expect(text(html)).toContain('承租人報修後，會列在這裡');
    expect(html).not.toContain('<button');
  });
});

describe('紀錄與操作（R3）', () => {
  it('已報修：內容、狀態、報修人，加開始處理、完成、取消', () => {
    const html = render({ load: ready([repair('reported')]) });
    const t = text(html);
    for (const s of ['水龍頭漏水', '已報修', '浴室', '李承租']) expect(t).toContain(s);
    for (const s of ['開始處理', '完成', '取消這筆紀錄']) expect(html).toMatch(new RegExp(`<button[^>]*>${s}</button>`));
  });
  it('處理中：沒有開始處理', () => {
    const html = render({ load: ready([repair('in_progress')]) });
    expect(html).not.toMatch(/<button[^>]*>開始處理<\/button>/);
    expect(html).toMatch(/<button[^>]*>完成<\/button>/);
  });
  it('已完成：寫費用與付款方，沒有操作', () => {
    const html = render({ load: ready([repair('completed', { cost: 0, payer: 'lessor', completedOn: '2026-12-12' })]) });
    const t = text(html);
    expect(t).toContain('已完成');
    expect(t).toContain('新台幣 0 元');
    expect(t).toContain('出租人');
    expect(html).not.toContain('取消這筆紀錄');
  });
  it('已取消：寫取消原因', () => {
    const t = text(render({ load: ready([repair('cancelled', { cancelReason: '承租人自己修好' })]) }));
    expect(t).toContain('已取消');
    expect(t).toContain('承租人自己修好');
  });
  it('唯讀：有紀錄但沒有任何操作按鈕；不能代為處理時寫原因', () => {
    const html = render({ load: ready([repair('reported')], meta({ canManage: false, canOwnerHandle: true })) });
    expect(html).not.toContain('<button');
    expect(text(html)).toContain('業者目前不能代為處理');
  });
});

describe('轉租的修繕紀錄匯出（R4）', () => {
  it('轉租：下載連結接匯出 API；能管理時有寄給承租人', () => {
    const html = render({ caseKind: 'sublease', load: ready([repair('reported')]) });
    expect(html).toMatch(/<a[^>]*href="\/api\/cases\/C1\/repairs\/export"[^>]*>下載修繕紀錄 PDF<\/a>/);
    expect(html).toMatch(/<button[^>]*>寄給承租人<\/button>/);
  });
  it('轉租、唯讀：只能下載', () => {
    const html = render({ caseKind: 'sublease', load: ready([repair('reported')], meta({ canManage: false })) });
    expect(html).toContain('下載修繕紀錄 PDF');
    expect(html).not.toContain('寄給承租人');
  });
  it('租賃：沒有匯出', () => {
    expect(render({ load: ready([repair('reported')]) })).not.toContain('下載修繕紀錄 PDF');
  });
});

describe('接進頁籤', () => {
  const base = demoCaseDetail(detailAccountsFor('L-04')[0].email, 'L-04', '2026-12-17')!;
  const view = (over: Partial<CaseDetailView>): CaseDetailView => ({ ...base, scope: 'host', ...over });
  const mounted = (over: Partial<CaseDetailView>) => renderToStaticMarkup(createElement('div', null, casePanes(view(over)).handover));

  it('租賃類案件的點交與修繕頁籤同時有點交與修繕，點交沒有被取代', () => {
    for (const kind of ['lease', 'master_lease', 'sublease'] as const) {
      const t = text(mounted({ kind, state: 'active' }));
      expect(t, kind).toContain('正在讀取修繕紀錄');
      expect(t, kind).toContain('正在讀取點交紀錄');
    }
  });
  it('委託類案件沒有', () => {
    expect(casePanes(view({ kind: 'management', state: 'active' })).handover).toBeUndefined();
  });
});
