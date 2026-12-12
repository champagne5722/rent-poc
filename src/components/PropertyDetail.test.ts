// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { KEYED_ANCHOR, ownership, registration } from '@/components/registration/registration-fixtures';
import { LAPSED_NOTIFICATION } from '@/lib/ownership/messages';
import type { PropertyDetailData } from '@/lib/property-detail-load';
import type { Property, PropertyOwnershipRoster, PropertyStage } from '@/lib/types';
import OwnershipPanel from './OwnershipPanel';
import PropertyDetail from './PropertyDetail';
import AnchorPanel from './property/AnchorPanel';

// 物件詳情頁依階段顯示（MIL-221 畫面段）：所有權已變更的物件唯讀，不出現新增分租單位、補建號、修正建號、上傳謄本與建立案件。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties/P1',
}));

function data(stage: Extract<PropertyStage, 'property' | 'ownership_changed'>): PropertyDetailData {
  const { step: _step, ...base } = registration('P1', 'under_review');
  void _step;
  const property: Property = {
    ...base,
    stage,
    anchor: KEYED_ANCHOR,
    // 所有權已變更的物件，核對狀態仍是待核對：畫面要用 stage 判斷
    verification_status: stage === 'property' ? 'verified' : 'pending_verification',
    unit: { suffix: '0000', label: null, floor: null, unit_type: 'whole', status: 'active', display_code: 'F18-P1' },
  };
  return {
    property,
    units: [],
    ownership: ownership('P1', 'under_review', {
      verification_status: property.verification_status,
      node_status: stage === 'property' ? 'verified' : 'lapsed',
      messages: [],
      can_submit: stage !== 'property',
    }),
    roster: null,
    cases: [],
    // 故意給一個能建的種類：所有權已變更時，畫面也不得出現入口
    availableCaseKinds: ['lease'],
    orgKind: 'owner',
    brokerChoice: { state: 'hidden' } as unknown as PropertyDetailData['brokerChoice'],
    listing: null,
    canManageListing: false,
  };
}

const render = (stage: Extract<PropertyStage, 'property' | 'ownership_changed'>) => renderToStaticMarkup(createElement(PropertyDetail, data(stage)));

describe('物件詳情頁：所有權已變更', () => {
  it('用 StatusTag 顯示「所有權登記已變更」，不顯示待平台核對文件', () => {
    const html = render('ownership_changed');
    expect(html).toContain('所有權登記已變更');
    expect(html).not.toContain('待平台核對文件');
  });

  it('唯讀：下一步寫明只能查看，沒有新增分租單位、補建號、修正建號、上傳謄本與建立案件', () => {
    const html = render('ownership_changed');
    expect(html).toContain('所有權登記已變更，物件只能查看');
    // 說明文字會提到這些詞，所以只比對按鈕的標記
    expect(html).not.toContain('<span>新增分租單位</span>');
    expect(html).not.toContain('<span>建立租賃案件</span>');
    expect(html).not.toContain('<span>建立案件</span>');
    expect(html).toContain('這個物件沒有案件。所有權登記已變更，物件唯讀，不能建立案件。');
  });
});

// antd 的按鈕在兩個中文字之間插入空白，所以標記是「封 存」。
describe('物件詳情頁：封存的入口（MIL-233）', () => {
  it('所有權已變更：頁首有封存，沒有新增分租單位，也沒有刪除', () => {
    const html = render('ownership_changed');
    expect(html).toContain('<span>封 存</span>');
    expect(html).not.toContain('<span>新增分租單位</span>');
    expect(html).not.toContain('刪除');
  });

  it('一般的物件：頁首有新增分租單位與封存，沒有刪除', () => {
    const html = render('property');
    expect(html).toContain('<span>新增分租單位</span>');
    expect(html).toContain('<span>封 存</span>');
    expect(html).not.toContain('刪除');
  });

  it('封存是預設按鈕，不用 primary 或 danger 樣式', () => {
    for (const stage of ['property', 'ownership_changed'] as const) {
      const button = render(stage).match(/<button[^>]*><span>封 存<\/span><\/button>/)?.[0] ?? '';
      expect(button).not.toBe('');
      expect(button).not.toContain('ant-btn-primary');
      expect(button).not.toContain('dangerous');
    }
  });

  it('已封存的物件不再顯示封存', () => {
    const base = data('ownership_changed');
    const html = renderToStaticMarkup(createElement(PropertyDetail, { ...base, property: { ...base.property, archived_at: '2026-11-28T00:00:00.000Z' } }));
    expect(html).toContain('已封存');
    expect(html).not.toContain('<span>封 存</span>');
  });
});

describe('物件詳情頁：一般的物件', () => {
  it('有新增分租單位與建立案件的入口，標籤是核對狀態', () => {
    const html = render('property');
    expect(html).toContain('新增分租單位');
    expect(html).toContain('建立租賃案件');
    expect(html).not.toContain('所有權登記已變更');
  });
});

// 「建號與核對」分頁的內容在分頁裡，靜態輸出只畫第一個分頁，所以直接渲染兩個區塊。
describe('建號與謄本區塊：所有權已變更時唯讀', () => {
  const { property, ownership: own } = data('ownership_changed');
  const html = (readOnly: boolean) =>
    renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement(AnchorPanel, { property, onChanged: () => undefined, readOnly }),
        createElement(OwnershipPanel, { ownership: own, archived: false, ownershipChanged: readOnly, onChanged: () => undefined }),
      ),
    );

  it('唯讀：沒有補建號、修正建號與謄本上傳表單，說明原因', () => {
    const out = html(true);
    expect(out).not.toContain('修正建號');
    expect(out).not.toContain('補建號');
    expect(out).not.toContain('送出謄本');
    // 與失效通知用同一個常數（MIL-225）
    expect(out).toContain(LAPSED_NOTIFICATION.body);
  });

  it('不唯讀時有修正建號與上傳謄本', () => {
    const out = html(false);
    expect(out).toContain('修正建號');
    expect(out).toContain('送出謄本');
  });
});

// 所有權部區塊（MIL-223 畫面段）：在分頁之上，所以靜態輸出看得到。
describe('物件詳情頁：所有權部區塊', () => {
  const withRoster = (roster: PropertyOwnershipRoster | null) =>
    renderToStaticMarkup(createElement(PropertyDetail, { ...data('property'), roster }));

  it('roster 是 null（還沒核對通過或不是共有人）：沒有區塊', () => {
    expect(withRoster(null)).not.toContain('共有人數');
  });

  it('共有：顯示類型、共有人數、每一列與自己的那一列', () => {
    const html = withRoster({
      ownership_type: 'common',
      printed_on: '2026-11-20',
      recorded: true,
      row_count: 2,
      rows: [
        { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
        { row_no: 2, registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, share_presumed: false, is_mine: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
      ],
    });
    expect(html).toContain('共有人數');
    expect(html).toContain('2 人');
    expect(html).toContain('王○華');
    expect(html).toContain('你的這一列');
  });

  it('單獨所有：只顯示「單獨所有」', () => {
    const html = withRoster({
      ownership_type: 'sole',
      printed_on: null,
      recorded: false,
      row_count: 1,
      rows: [{ row_no: 1, registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 1, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null }],
    });
    expect(html).toContain('單獨所有');
    expect(html).not.toContain('共有人數');
  });
});
