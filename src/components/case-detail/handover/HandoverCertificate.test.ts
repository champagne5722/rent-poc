// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SeatOptions } from '@/lib/practitioner-assignment/service';
import { ExternalCompletionEntry, ExternalCompletionFormBody, ExternalCompletionRecordView } from './HandoverExternal';
import { PractitionerPicker } from './HandoverPractitioner';

// 點交證明送簽選專任管理人員、記錄系統外完成（#1100）：畫什麼、有哪些欄位與確認。網路形狀在 certificate-api.test.ts 與 external-completion-api.test.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

const OPTIONS: SeatOptions = {
  available: true,
  registryKind: 'live',
  seats: [
    {
      ruleId: 'seat-1', label: '專任管理人員', partyRole: null, licenseKind: 'management',
      entities: [
        { id: 'E1', name: '好管家公司', partySigners: [], practitioners: [{ id: 'PR1', name: '陳專任', title: '租賃住宅管理人員', renewalWindow: null }] },
        { id: 'E2', name: '停權公司', blockedReason: '缺少代管業別', partySigners: [], practitioners: [] },
      ],
    },
    { ruleId: 'seat-b', label: '經紀人員', partyRole: null, licenseKind: 'brokerage', external: true, notice: '仲介成交的經紀人由經紀業者自己指派，這裡不能選。', entities: [] },
  ],
};
const picker = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(PractitionerPicker, { contractType: 'lease', options: { status: 'ready', options: OPTIONS }, assignments: [], onChange: () => undefined, ...over } as never));

describe('選專任管理人員', () => {
  it('讀取中與讀不到：寫狀態與原因', () => {
    expect(text(picker({ options: { status: 'loading' } }))).toContain('正在讀取專任管理人員的候選清單');
    expect(text(picker({ options: { status: 'unavailable', message: '登錄服務停用' } }))).toContain('登錄服務停用');
  });

  it('列出執業主體與執業人員兩個選單；不能選的主體標示原因；經紀人席位只有說明', () => {
    const html = picker();
    const t = text(html);
    expect(t).toContain('專任管理人員');
    expect(html).toContain('<label');
    expect(t).toContain('執業主體');
    expect(t).toContain('執業人員');
    expect(html).toContain('好管家公司');
    expect(t).toContain('停權公司（不能選）');
    expect(t).toContain('缺少代管業別');
    expect(t).toContain('仲介成交的經紀人由經紀業者自己指派');
  });

  it('自家組織沒有任何執業主體：寫原因與去哪裡加入，不留一個空選單當作沒事', () => {
    const empty: SeatOptions = { available: true, registryKind: 'live', seats: [{ ruleId: 'seat-1', label: '專任管理人員', partyRole: null, licenseKind: 'management', entities: [] }] };
    const html = picker({ options: { status: 'ready', options: empty } });
    expect(text(html)).toContain('自家組織還沒有可以擔任這個席位的執業主體或執業人員');
    expect(html).toContain('href="/practice"');
  });

  it('選了執業主體但沒有可簽章的人：寫原因與去哪裡補', () => {
    const none: SeatOptions = { available: true, registryKind: 'live', seats: [{ ruleId: 'seat-1', label: '專任管理人員', partyRole: null, licenseKind: 'management', entities: [{ id: 'E1', name: '好管家公司', partySigners: [], practitioners: [] }] }] };
    const html = picker({ options: { status: 'ready', options: none }, assignments: [{ slot: 'seat-1', entityId: 'E1', practitionerId: '', partySignerId: null }] });
    expect(text(html)).toContain('這個執業主體目前沒有可簽章的執業人員');
    expect(html).toContain('href="/practice"');
  });

  it('執業主體全部不能選：除了原因，也寫去哪裡補', () => {
    const blocked: SeatOptions = { available: true, registryKind: 'live', seats: [{ ruleId: 'seat-1', label: '受託人', partyRole: null, licenseKind: 'management', entities: [{ id: 'E2', name: '停權公司', blockedReason: '缺少代管業別', partySigners: [], practitioners: [] }] }] };
    const html = picker({ options: { status: 'ready', options: blocked } });
    expect(text(html)).toContain('缺少代管業別');
    expect(text(html)).toContain('目前沒有可以選的執業主體');
    expect(html).toContain('href="/practice"');
  });

  it('執業主體沒有可選的當事人簽署人：寫原因與去哪裡補', () => {
    const noSigner: SeatOptions = { available: true, registryKind: 'live', seats: [{ ruleId: 'seat-1', label: '執業人員', partyRole: 'party_b', licenseKind: 'management', entities: [{ id: 'E1', name: '好管家公司', partySigners: [], practitioners: [{ id: 'PR1', name: '陳專任', renewalWindow: null }] }] }] };
    const html = picker({ options: { status: 'ready', options: noSigner }, contractType: 'master_lease', assignments: [{ slot: 'seat-1', entityId: 'E1', practitionerId: '', partySignerId: null }] });
    expect(text(html)).toContain('沒有可選的當事人簽署人');
    expect(html).toContain('href="/practice"');
  });

  it('選了執業主體後，人員選單列出該主體的人員', () => {
    const html = picker({ assignments: [{ slot: 'seat-1', entityId: 'E1', practitionerId: '', partySignerId: null }] });
    expect(text(html)).toContain('陳專任（租賃住宅管理人員）');
  });

  it('沒有席位可選時不畫任何東西', () => {
    expect(picker({ options: { status: 'ready', options: { available: true, registryKind: 'live', seats: [] } } })).toBe('');
  });
});

describe('記錄證明在系統外完成', () => {
  it('入口：記錄是次要按鈕並寫提示；簽署中只有說明', () => {
    const rec = renderToStaticMarkup(createElement(ExternalCompletionEntry, { kind: 'record', caseId: 'C1', inspectionId: 'I1', onRecorded: () => undefined }));
    expect(rec).toMatch(/<button[^>]*>記錄證明在系統外完成<\/button>/);
    const signing = renderToStaticMarkup(createElement(ExternalCompletionEntry, { kind: 'signing', caseId: 'C1', inspectionId: 'I1', onRecorded: () => undefined }));
    expect(text(signing)).toContain('要先撤回才能記錄');
    expect(signing).not.toContain('<button');
  });

  it('視窗內容：寫記錄之後的後果，完成日期、備註、掃描檔三個欄位，記錄是主要按鈕', () => {
    const html = renderToStaticMarkup(createElement(ExternalCompletionFormBody, { today: '2026-12-20', busy: false, failure: null, onSubmit: async () => true, onClose: () => undefined }));
    const t = text(html);
    expect(t).toContain('記錄不能修改，也不能刪除');
    expect(t).toContain('案件進入結算中');
    for (const label of ['完成日期', '備註', '掃描檔（選填）']) expect(t).toContain(label);
    expect(html).toContain('type="date"');
    expect(html).toContain('max="2026-12-20"');
    expect(html).toContain('type="file"');
    expect(html).toContain('accept="application/pdf"');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>記錄<\/button>/);
  });

  it('記錄之後：主辦端看到備註與掃描檔下載，其他人只看到完成日期', () => {
    const rec = { completedOn: '2026-12-10', note: '已在店內簽完', recordedAt: '2026-12-11T00:00:00Z', hasScan: true, scanName: 'scan.pdf' } as never;
    const host = renderToStaticMarkup(createElement(ExternalCompletionRecordView, { caseId: 'C1', inspectionId: 'I1', record: rec, summary: null }));
    expect(text(host)).toContain('已在店內簽完');
    expect(host).toContain('/api/cases/C1/inspections/I1/external-completion/scan');
    const party = renderToStaticMarkup(createElement(ExternalCompletionRecordView, { caseId: 'C1', inspectionId: 'I1', record: null, summary: { completedOn: '2026-12-10' } as never }));
    expect(text(party)).toContain('2026-12-10');
    expect(party).not.toContain('scan');
  });
});
