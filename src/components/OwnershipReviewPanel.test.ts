// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { OwnershipReviewDetail } from '@/lib/ownership/desk';
import type { OwnershipConflictView, OwnershipRosterReview } from '@/lib/types';
import { OWNERSHIP_ROSTER_NOTICE } from '@/lib/ownership/messages';
import { conflictView, draftRoster } from './ownership/conflict/test-fixtures';
import OwnershipReviewPanel from './OwnershipReviewPanel';

// 審核台的核對面板（MIL-223 畫面段）：判定表單、被個案擋住時的草稿、已判定時記下的所有權部。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。
// 兩項比對選完之後才出現的欄位（所有權部或登記名義人）靠互動，顯示的判斷在 roster-form.test.ts 的 decisionFieldVisibility。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/desk/ownership/ITEM1',
}));

const roster = (status: 'recorded' | 'draft'): OwnershipRosterReview => ({
  status,
  ownership_type: 'common',
  printed_on: '2026-11-20',
  rows: [
    { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, share_presumed: false, is_applicant: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
    { row_no: 2, registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, share_presumed: false, is_applicant: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
  ],
});

function detail(over: { open: boolean; held: boolean; roster: OwnershipRosterReview | null; resolution?: string }): OwnershipReviewDetail {
  return {
    item: {
      id: '01JITEM000000000000000001',
      type: 'leasing_authority',
      status: over.open ? 'open' : 'resolved',
      resolution: over.resolution ?? null,
      createdAt: '2026-11-20T01:00:00Z',
      resolvedAt: over.open ? null : '2026-11-21T01:00:00Z',
      waitingBusinessMs: 3_600_000,
      overdue: false,
      held: over.held,
      conflictId: null,
      conflictStatus: null,
    },
    claimantOrgName: '王家',
    claimedKey: { cityCode: 'F', townCode: '18', sectionCode: '0001', buildingNo: '00001', subNo: '000' },
    claimedKeyNames: { cityName: '臺北市', townName: '大安區', sectionName: '龍泉', sectionSubName: '一' },
    node: null,
    submission: {
      id: 'S1',
      seq: 1,
      claimed_owner_name: '王大明',
      acquired_at: '2026-11-19T00:00:00Z',
      submitted_at: '2026-11-20T01:00:00Z',
      trust: null,
      file_name: 'transcript.pdf',
      content_type: 'application/pdf',
      byte_size: 1024,
    },
    fileUrl: '/api/desk/ownership/01JITEM000000000000000001/file',
    roster: over.roster,
  } as unknown as OwnershipReviewDetail;
}

const render = (d: OwnershipReviewDetail) => renderToStaticMarkup(createElement(OwnershipReviewPanel, { detail: d }));

describe('審核台核對面板：還沒判定', () => {
  const html = render(detail({ open: true, held: false, roster: null }));

  it('有兩項比對與送出判定，還沒選時不出現所有權部與登記名義人欄位', () => {
    expect(html).toContain('建號是否與謄本相符');
    expect(html).toContain('送出判定');
    expect(html).not.toContain('謄本的所有權部');
    expect(html).not.toContain('謄本列印日期');
  });

  it('還沒預覽時不出現確認的步驟，送出判定按鈕沒有錯誤可指（MIL-225 U1）', () => {
    expect(html).not.toContain('確認判定結果');
    expect(html).not.toContain('確認送出判定');
    expect(html).not.toContain('decision-preview-error');
  });

  it('原本單獨的登記名義人欄位不再預設出現', () => {
    expect(html).not.toContain('謄本上的登記名義人（已遮罩）');
  });
});

describe('審核台核對面板：被個案擋住（held）', () => {
  const html = render(detail({ open: true, held: true, roster: roster('draft') }));

  it('不再顯示判定表單', () => {
    expect(html).not.toContain('送出判定');
  });

  it('唯讀顯示暫存的草稿', () => {
    expect(html).toContain('謄本的所有權部（暫存草稿）');
    expect(html).toContain('王○明');
    expect(html).toContain('王○華');
    expect(html).toContain('申請人');
    expect(html).not.toContain('<input name="roster');
  });
});

describe('審核台核對面板：已判定', () => {
  const html = render(detail({ open: false, held: false, roster: roster('recorded'), resolution: 'verified' }));

  it('顯示判定結果與記下的所有權部，唯讀', () => {
    expect(html).toContain('判定結果');
    expect(html).toContain('謄本的所有權部');
    expect(html).not.toContain('暫存草稿');
    expect(html).toContain('分別共有');
    expect(html).toContain('1/2');
    expect(html).not.toContain('送出判定');
  });

  it('判定不符的項目沒有所有權部，不畫那一塊', () => {
    const mismatch = render(detail({ open: false, held: false, roster: null, resolution: 'failed' }));
    expect(mismatch).toContain('判定結果');
    expect(mismatch).not.toContain('謄本的所有權部');
  });
});

// 矛盾個案（MIL-225 畫面段二）：項目有個案時，個案區塊取代判定表單，所有權部的固定提示只出現一次。
describe('審核台核對面板：有矛盾個案', () => {
  const withConflict = (d: OwnershipReviewDetail, conflict: OwnershipConflictView | null) =>
    renderToStaticMarkup(createElement(OwnershipReviewPanel, { detail: d, conflict }));
  const openDetail = (over: { conflictStatus?: 'open' | 'decided' } = {}) => {
    const d = detail({ open: true, held: true, roster: { ...draftRoster } });
    return { ...d, item: { ...d.item, conflictId: '01JCONFLICT0000000000000001', conflictStatus: over.conflictStatus ?? 'open' } } as OwnershipReviewDetail;
  };

  it('個案還開著：顯示個案區塊與三種決定，取代判定表單', () => {
    const html = withConflict(openDetail(), conflictView());
    expect(html).toContain('兩方都通過核對，需要你決定');
    expect(html).toContain('先前的一方');
    expect(html).toContain('所有權部比對');
    expect(html).toContain('送出決定');
    expect(html).not.toContain('送出判定');
    expect(html).not.toContain('建號是否與謄本相符');
  });

  it('草稿在所有權部比對裡顯示，不再另外顯示暫存草稿的區塊，固定提示只有一次', () => {
    const html = withConflict(openDetail(), conflictView());
    expect(html).not.toContain('謄本的所有權部（暫存草稿）');
    expect(html.split(OWNERSHIP_ROSTER_NOTICE)).toHaveLength(2);
  });

  it('個案已決定：顯示決定，項目已處理，所有權部只有一個區塊', () => {
    const d = detail({ open: false, held: false, roster: { ...draftRoster, status: 'recorded' }, resolution: 'match' });
    const decidedDetail = { ...d, item: { ...d.item, conflictId: '01JCONFLICT0000000000000001', conflictStatus: 'decided' as const } } as OwnershipReviewDetail;
    const html = withConflict(
      decidedDetail,
      conflictView({ status: 'decided', decision: 'coexist', decisionReason: '同為共有人', decidedBy: '營運者甲', decidedAt: '2026-11-28T04:00:00.000Z', affectedCaseCount: 0 }),
    );
    expect(html).toContain('個案的決定');
    expect(html).toContain('加入為共有人');
    expect(html).toContain('判定結果');
    expect(html).not.toContain('送出決定');
    expect(html).not.toContain('所有權部比對');
    expect(html.split(OWNERSHIP_ROSTER_NOTICE)).toHaveLength(2);
  });

  it('沒有個案時畫面與以前相同：沒有個案區塊', () => {
    const html = withConflict(detail({ open: true, held: false, roster: null }), null);
    expect(html).toContain('送出判定');
    expect(html).not.toContain('所有權部比對');
    expect(html).not.toContain('送出決定');
  });
});
