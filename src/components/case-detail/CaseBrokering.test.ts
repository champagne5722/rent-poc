// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailBrokering, CaseDetailView } from '@/lib/case-detail/view';
import { demoCaseDetail, detailAccountsFor } from '@/lib/demo-seed/mock-data/case-detail';
import CaseDetailNext from './CaseDetailNext';
import { AssignBrokerForm } from './CaseBrokering';
import { UploadDisclosureForm } from './UploadDisclosureForm';

// 經紀業者在委託租賃案件頁的兩個操作（#1048）：指派經紀人、上傳不動產說明書。
// 欄位各 1 個，不到 5 個，所以用對話框（Modal）；容器在按下之前不出現。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), useSearchParams: () => new URLSearchParams() }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const base = demoCaseDetail(detailAccountsFor('L-04')[0].email, 'L-04', '2026-12-17')!;
const task = (over: Partial<CaseDetailBrokering['tasks'][number]> = {}): CaseDetailBrokering['tasks'][number] => ({
  leaseCaseId: '01JABCDEFGHJKMNPQRSTVWXYZ0',
  label: 'VWXYZ0',
  draft: true,
  brokerEmploymentId: null,
  brokerName: null,
  disclosureStatus: null,
  disclosureFileName: null,
  ...over,
});
const brokering = (over: Partial<CaseDetailBrokering> = {}): CaseDetailBrokering => ({ tasks: [task()], candidates: [{ employmentId: 'E1', name: '周經紀' }], canEdit: true, ...over });
const render = (b?: CaseDetailBrokering, over: Partial<CaseDetailView> = {}) => renderToStaticMarkup(createElement(CaseDetailNext, { detail: { ...base, scope: 'host', mainAction: undefined, ...over, ...(b ? { brokering: b } : {}) } }));
const primaries = (html: string) => html.match(/data-slot="button"[^>]*data-variant="default"/g) ?? [];

describe('委託租賃案件頁的仲介成交區', () => {
  it('有權限、租約是草稿：看到「指派經紀人」與「上傳不動產說明書」，兩個都不是主要按鈕', () => {
    const html = render(brokering());
    expect(html).toMatch(/<button[^>]*aria-label="指派經紀人（租賃案件 VWXYZ0）"[^>]*>指派經紀人<\/button>/);
    expect(html).toMatch(/<button[^>]*>上傳不動產說明書<\/button>/);
    expect(text(html)).toContain('沒有指派');
    expect(text(html)).toContain('還沒上傳');
    expect(primaries(html)).toHaveLength(0);
    expect(html).not.toContain('role="dialog"');
  });

  it('已指派、已上傳：按鈕改成改派與換檔，寫出經紀人與檔名和狀態', () => {
    const html = render(brokering({ tasks: [task({ brokerEmploymentId: 'E1', brokerName: '周經紀', disclosureStatus: 'draft', disclosureFileName: '說明書.pdf' })] }));
    expect(html).toMatch(/<button[^>]*>改派經紀人<\/button>/);
    expect(html).toMatch(/<button[^>]*>換一份不動產說明書<\/button>/);
    const t = text(html);
    expect(t).toContain('周經紀');
    expect(t).toContain('說明書.pdf');
    expect(t).toContain('還沒送簽');
  });

  it('說明書簽署中或已完成：不能換檔，仍可看狀態；租約已送簽：兩個按鈕都沒有', () => {
    const signing = render(brokering({ tasks: [task({ brokerName: '周經紀', disclosureStatus: 'signing', disclosureFileName: 'a.pdf' })] }));
    expect(signing).not.toMatch(/<button[^>]*>(換一份|上傳)不動產說明書<\/button>/);
    expect(text(signing)).toContain('簽署中');
    const sent = render(brokering({ tasks: [task({ draft: false, brokerName: '周經紀' })] }));
    expect(sent).not.toMatch(/<button[^>]*>(指派經紀人|改派經紀人|上傳不動產說明書|換一份不動產說明書)<\/button>/);
  });

  it('沒有寫入權限：看得到狀態，沒有任何按鈕', () => {
    const html = render(brokering({ canEdit: false }));
    expect(text(html)).toContain('仲介成交的租賃案件');
    expect(html).not.toMatch(/<button[^>]*>(指派經紀人|上傳不動產說明書)<\/button>/);
  });

  it('資料沒帶（其他組織、不是委託租賃案件）或案件成員：整區不出現', () => {
    expect(text(render())).not.toContain('仲介成交的租賃案件');
    expect(text(render(brokering(), { scope: 'member', signingItems: [], otherItems: [] }))).not.toContain('仲介成交的租賃案件');
  });
});

describe('指派經紀人的對話框內容', () => {
  const form = (candidates = [{ employmentId: 'E1', name: '周經紀' }]) =>
    renderToStaticMarkup(createElement(AssignBrokerForm, { candidates, current: null, busy: false, error: null, onSubmit: () => undefined, onCancel: () => undefined, onEdit: () => undefined }));

  it('還沒選人：送出鈕停用；欄位有看得到的標籤', () => {
    const html = form();
    expect(html).toMatch(/<label[^>]*>簽章的經紀人<\/label>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>指派<\/button>/);
    expect(html).toContain('周經紀');
  });

  it('沒有可簽章的經紀人：寫出原因與去處，送出鈕停用', () => {
    const html = form([]);
    expect(text(html)).toContain('目前沒有可簽章的經紀人');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>指派<\/button>/);
  });

  it('送出失敗：原因顯示在欄位旁並標示欄位錯誤', () => {
    const html = renderToStaticMarkup(createElement(AssignBrokerForm, { candidates: [{ employmentId: 'E1', name: '周經紀' }], current: 'E1', busy: false, error: '租約已送簽，不能改派經紀人', onSubmit: () => undefined, onCancel: () => undefined, onEdit: () => undefined }));
    expect(html).toMatch(/role="alert"[^>]*>租約已送簽，不能改派經紀人/);
    expect(html).toContain('aria-invalid="true"');
  });
});

describe('上傳不動產說明書的對話框內容', () => {
  const form = (error: string | null = null) =>
    renderToStaticMarkup(createElement(UploadDisclosureForm, { replacing: false, busy: false, error, onSubmit: () => undefined, onCancel: () => undefined, onEdit: () => undefined }));

  it('還沒選檔：送出鈕停用；寫出只收 PDF 與 10 MB 的限制和簽署順序', () => {
    const html = form();
    expect(html).toMatch(/<label[^>]*>不動產說明書（PDF）<\/label>/);
    expect(html).toContain('accept="application/pdf"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>上傳<\/button>/);
    expect(text(html)).toContain('10 MB');
    expect(text(html)).toContain('經紀人、出租人、承租人依序簽完');
  });

  it('上傳失敗：寫出原因，欄位標示錯誤', () => {
    const html = form('不動產說明書只收 PDF');
    expect(html).toMatch(/role="alert"[^>]*>不動產說明書只收 PDF/);
    expect(html).toContain('aria-invalid="true"');
  });
});
