// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PROTOTYPE_MARK } from '@/lib/design-system/prototype-cases';
import type { CaseDetailView, CaseMainAction } from '@/lib/case-detail/view';
import CaseDetailNext, { type CaseDetailNextProps } from './CaseDetailNext';
import { caseDetail, signingLease } from './test-fixtures';

// 正式的案件詳情換成認可的原型的版面（#1394，ADR-0119 決議 8 到 10）：官方外框、詳情頁版型 DashboardDetailTemplate。
// 和原型的差別只有三件：沒有「原型，假資料」標示、沒有切換狀況的按鈕、內容是真實資料。
// 九種案件狀態用資料庫的資料和原型比對的測試在 CaseDetailNext.nine-states.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/cases/C1',
  useSearchParams: () => new URLSearchParams(),
}));

const html = (props: CaseDetailNextProps) => renderToStaticMarkup(createElement(CaseDetailNext, props));
const text = (s: string) => s.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
/** 頁首：標題、狀態、脈絡與主要動作（到結果區之前）。 */
const heading = (s: string) => s.slice(s.indexOf('data-slot="page-heading"'), s.indexOf('role="status"'));
const SIGNERS = [{ order: 1, role: '承租人', name: '林小華' }, { order: 2, role: '出租人', name: '陳大明' }];
const send = (over: Partial<CaseMainAction> = {}): CaseMainAction => ({ contractId: 'C-LEASE-SIGNING', documentName: '住宅租賃契約', keys: ['send'], primary: 'send', sendPlan: { blockers: [], signers: SIGNERS, method: 'online' }, ...over });

describe('正式的案件詳情（官方外觀）', () => {
  it('官方外框與詳情版型；麵包屑是「案件 › 這一件」，側欄是真實的選單（案件反白）', () => {
    const out = html({ detail: signingLease() });
    expect(out).toContain('data-official=""');
    expect(out).toContain('data-template="detail"');
    expect(out).toMatch(/<nav[^>]*aria-label="目前位置"[\s\S]*?<a[^>]*href="\/cases"[^>]*>案件<\/a>/);
    expect(out).toMatch(/href="\/cases"[^>]*data-active="true"|data-active="true"[^>]*href="\/cases"/);
    expect(out).not.toContain('安心租賃管理');
  });

  it('沒有「原型，假資料」標示與切換狀況的按鈕；連結不連到展示站', () => {
    const out = html({ detail: signingLease() });
    expect(out).not.toContain(PROTOTYPE_MARK.title);
    expect(out).not.toContain('data-slot="prototype-banner"');
    expect(out).not.toContain('切換要看的狀況');
    expect(out).not.toContain('切換案件狀態');
    expect(out).not.toContain('/settings/design-system');
  });

  it('由上而下是頁首、下一步、屬性、內容；頁首寫案件種類與主辦', () => {
    const out = html({ detail: signingLease() });
    const order = ['data-slot="page-heading"', 'data-slot="detail-lead"', 'data-slot="detail-facts"', 'data-slot="detail-body"'].map((m) => out.indexOf(m));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text(heading(out))).toContain('租賃案件，主辦：甲管理公司');
  });

  it('主要動作在頁首右端，至多一個；送簽是唯一的主要按鈕', () => {
    const out = html({ detail: signingLease({ mainAction: send() }) });
    const actions = out.slice(out.indexOf('data-slot="page-actions"'), out.indexOf('role="status"'));
    expect(actions).toMatch(/<button[^>]*data-variant="default"[^>]*>送簽<\/button>/);
    expect(out.match(/data-slot="button"[^>]*data-variant="default"/g) ?? []).toHaveLength(1);
  });

  it('撤回與送簽前還差的項目不在頁首，在那一項文件的列底下', () => {
    const voiding = html({ detail: signingLease({ mainAction: send({ keys: ['void'], primary: null, sendPlan: null }) }) });
    expect(voiding).not.toContain('data-slot="page-actions"');
    const row = voiding.slice(voiding.indexOf('aria-labelledby="detail-signing"'));
    expect(row).toMatch(/<button[^>]*>撤回<\/button>/);
    const blocked = html({ detail: signingLease({ mainAction: send({ keys: [], primary: null, sendPlan: { blockers: ['租金還沒填'], signers: SIGNERS, method: 'online' } }) }) });
    expect(blocked).not.toContain('data-slot="page-actions"');
    expect(text(blocked.slice(blocked.indexOf('aria-labelledby="detail-signing"')))).toContain('租金還沒填');
  });

  it('「下一步」沒有「現在輪到誰」：資料裡帶了負責人也不寫', () => {
    const detail = signingLease();
    expect(detail.nextStep.owner).toBeTruthy();
    const lead = html({ detail }).split('data-slot="detail-lead"')[1].split('</section>')[0];
    expect(text(lead)).toContain(detail.nextStep.headline);
    expect(text(lead)).not.toMatch(/負責人|輪到/);
    expect(text(lead)).not.toContain(detail.nextStep.owner!);
  });

  it('委託案件的屬性有「到期日」（資料由載入時的規則給出），其他案件沒有這一列', () => {
    const mandate = caseDetail('management', 'active', { facts: [...caseDetail('management', 'active').facts.slice(0, 5), { label: '到期日', value: '2027-03-31（還有 97 天）' }] });
    const facts = (s: string) => s.slice(s.indexOf('data-slot="detail-facts"'), s.indexOf('</dl>', s.indexOf('data-slot="detail-facts"')));
    expect(text(facts(html({ detail: mandate })))).toContain('|到期日|2027-03-31（還有 97 天）|');
    expect(text(facts(html({ detail: signingLease() })))).not.toContain('到期日');
  });

  it('文件項目連到真實的合約文件頁', () => {
    expect(html({ detail: signingLease() })).toContain('href="/contracts/C-LEASE-SIGNING"');
  });

  it('別的組織的案件成員：沒有主要動作與文件項目的操作，即使資料裡帶了', () => {
    const member: CaseDetailView = { ...signingLease({ mainAction: send() }), scope: 'member', signingItems: [], otherItems: [] };
    const out = html({ detail: member });
    expect(out).not.toContain('data-slot="page-actions"');
    expect(out).not.toMatch(/>送簽<\/button>/);
  });
});

describe('正式的案件詳情：每一種狀況都在官方外框裡（#1394）', () => {
  it('載入中：骨架，順序和載入後相同，麵包屑照常', () => {
    const out = html({ status: 'loading' });
    expect(out).toContain('data-official=""');
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('role="progressbar"');
    expect(out).toMatch(/<a[^>]*href="\/cases"[^>]*>案件<\/a>/);
  });

  it('載入失敗：寫原因，能重新載入同一件案件', () => {
    const out = html({ status: 'error', caseId: '01HZX0000000000000000000AB' });
    expect(text(out)).toContain('案件讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。');
    expect(out).toMatch(/<a[^>]*href="\/cases\/01HZX0000000000000000000AB"[^>]*>重新載入<\/a>/);
  });

  it('找不到案件：標題是找不到案件，寫原因與回到案件列表', () => {
    const out = html({ status: 'not_found' });
    expect(out).toMatch(/<h1[^>]*>找不到案件<\/h1>/);
    expect(text(out)).toContain('這個案件不存在，或你不是這個案件的成員。請回到案件列表選擇案件。');
    expect(out).toMatch(/<a[^>]*href="\/cases"[^>]*>返回案件<\/a>/);
  });

  it('沒有權限：不顯示任何案件資料，寫原因與去處', () => {
    const out = html({ status: 'forbidden' });
    expect(out).toMatch(/<h1[^>]*>案件詳情<\/h1>/);
    expect(text(out)).toContain('目前的身分沒有查看案件的權限。請從左上角切換身分。');
    expect(out).not.toContain('href="/contracts/');
  });
});
