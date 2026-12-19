// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DRAFT_ENTRY_AVAILABLE } from '@/lib/mandate-requests/practice-detail';
import type { PracticeMandateRequest, PracticeRequestCase, PracticeRequestPrincipal, PracticeRequestUnit, PracticeRequestUnitMark } from '@/lib/types';
import PracticeRequestDetail from './PracticeRequestDetail';

// 申請詳情的擬約入口先隱藏（#903）：舊的建約精靈與合約編輯頁已移除，新版還沒有建立入口。
// 入口接回（#946 到 #948）時，把 DRAFT_ENTRY_AVAILABLE 改成 true，並把這份測試改成驗證入口顯示；
// 入口顯示時的行為由 mil-210-screens.test.ts 與 request-detail-notices.test.ts 驗證（那兩份把開關打開）。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/',
}));

const ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const unit = (n: number): PracticeRequestUnit => ({ property_id: `PP${n}`, rental_unit_id: `U${n}`, name: `大安區和平東路 ${n} 號`, address: `台北市大安區和平東路二段 ${n} 號` });
const GRANTED: PracticeRequestPrincipal = { access: 'granted', display_name: '王先生', email: 'wang@example.com' };
const MARKS: PracticeRequestUnitMark[] = [
  { rental_unit_id: 'U1', building_no: '1234', rights: { kind: 'whole' } },
  { rental_unit_id: 'U2', building_no: '1235', rights: { kind: 'whole' } },
];

const request = (extra: Partial<PracticeMandateRequest> = {}): PracticeMandateRequest => ({
  id: ID,
  kind: 'management',
  kind_label: '委託管理申請',
  status: 'accepted',
  created_at: '2026-11-10T02:00:00.000Z',
  deadline: '2026-12-10T02:00:00.000Z',
  submitted_at: '2026-11-11T02:00:00.000Z',
  withdrawn_at: null,
  accepted_at: '2026-11-12T02:00:00.000Z',
  manager_employment_id: 'E1',
  closed_at: null,
  closed_by: null,
  draft: null,
  transcript_file_name: null,
  unit_count: 2,
  units: [unit(1), unit(2)],
  ...extra,
});

const render = (req: PracticeMandateRequest, cases: PracticeRequestCase[] = []) =>
  renderToStaticMarkup(
    createElement(PracticeRequestDetail, {
      request: req,
      isAdmin: true,
      canDraft: true,
      candidates: [],
      managerName: '林小姐',
      managerCertificateNo: '內授營字第 300001 號',
      unitMarks: MARKS,
      principal: GRANTED,
      cases,
    }),
  );

describe('擬約入口先隱藏（#903）', () => {
  it('開關目前是關閉', () => {
    expect(DRAFT_ENTRY_AVAILABLE).toBe(false);
  });

  it('委託管理申請：沒有「擬定委託管理合約」，仍有「結束申請」', () => {
    const html = render(request());
    expect(html).not.toContain('擬定委託管理合約');
    expect(html).toContain('結束申請');
  });

  it('住宅包租申請：沒有「擬定包租合約」，沒有連到 /contracts/new 的連結', () => {
    const html = render(request({ kind: 'master_lease', kind_label: '住宅包租申請' }));
    expect(html).not.toContain('擬定包租合約');
    expect(html).not.toContain('/contracts/new');
  });

  it('委託租賃申請：沒有「擬定委託租賃合約」', () => {
    const html = render(request({ kind: 'letting_mandate', kind_label: '委託租賃申請' }));
    expect(html).not.toContain('擬定委託租賃合約');
  });

  it('已有案件時，仍可「前往案件」', () => {
    const html = render(request(), [{ id: 'CASE1', case_kind: 'management', state: 'draft', property_id: null }]);
    expect(html).toContain('前往案件');
    expect(html).toContain('href="/cases/CASE1"');
  });
});
