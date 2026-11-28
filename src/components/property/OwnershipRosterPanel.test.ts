// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PropertyOwnershipRoster } from '@/lib/types';
import OwnershipRosterPanel from './OwnershipRosterPanel';

// 物件頁的所有權部區塊（MIL-223 畫面段）。

const render = (roster: PropertyOwnershipRoster | null) => renderToStaticMarkup(createElement(OwnershipRosterPanel, { roster }));

const joint: PropertyOwnershipRoster = {
  ownership_type: 'common',
  printed_on: '2026-11-20',
  recorded: true,
  row_count: 3,
  rows: [
    { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
    { row_no: 2, registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 4, share_presumed: false, is_mine: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
    { row_no: 3, registration_seq: '0003', holder_masked: '李○美', share_num: 1, share_den: 4, share_presumed: false, is_mine: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
  ],
};

describe('物件頁的所有權部區塊', () => {
  it('讀不到（物件還沒成立或自己的節點沒核對）時不畫區塊', () => {
    expect(render(null)).toBe('');
  });

  it('共有：顯示類型、共有人數與每一列的遮罩姓名、應有部分', () => {
    const html = render(joint);
    expect(html).toContain('分別共有');
    expect(html).toContain('3 人');
    for (const text of ['王○明', '王○華', '李○美', '1/2', '1/4']) expect(html).toContain(text);
  });

  it('自己的那一列用文字標示，只有一列', () => {
    const html = render(joint);
    expect(html.match(/你的這一列/g)).toHaveLength(1);
    expect(html).toMatch(/王○明<\/td>[^]*?你的這一列/);
  });

  it('有列印日期時顯示；沒有（null，所有權變更後留下來的共有人）時不顯示日期那一列，也不出現空白或 null', () => {
    expect(render(joint)).toContain('謄本列印日期');
    expect(render(joint)).toContain('2026-11-20');
    const html = render({ ...joint, printed_on: null });
    expect(html).not.toContain('謄本列印日期');
    expect(html).not.toContain('null');
    expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    // 其餘照常：類型、共有人數、每一列
    for (const text of ['分別共有', '3 人', '王○明', '王○華', '李○美', '你的這一列']) expect(html).toContain(text);
  });

  it('不出現其他共有人有沒有加入平台的任何資訊', () => {
    const html = render(joint);
    expect(html).not.toMatch(/已加入|未加入|尚未加入|平台上|邀請|組織/);
  });

  it('公同共有推定均等的列標明推定', () => {
    const html = render({
      ...joint,
      ownership_type: 'joint',
      row_count: 2,
      rows: [
        { ...joint.rows[0], share_num: 1, share_den: 2, share_presumed: true },
        { ...joint.rows[1], share_num: 1, share_den: 2, share_presumed: true },
      ],
    });
    expect(html).toContain('公同共有');
    expect(html).toContain('推定均等');
  });

  it('單獨所有（已記錄）：只顯示「單獨所有」，不列表', () => {
    const html = render({
      ownership_type: 'sole',
      printed_on: '2026-11-20',
      recorded: true,
      row_count: 1,
      rows: [{ row_no: 1, registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 1, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null }],
    });
    expect(html).toContain('單獨所有');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('王○明');
    expect(html).not.toContain('尚未記錄');
  });

  it('沒有記錄：顯示「單獨所有」與一句說明', () => {
    const html = render({
      ownership_type: 'sole',
      printed_on: null,
      recorded: false,
      row_count: 1,
      rows: [{ row_no: 1, registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 1, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null }],
    });
    expect(html).toContain('單獨所有');
    expect(html).toContain('沒有記錄謄本的所有權部，系統視為單獨所有');
    expect(html).not.toContain('<table');
  });
});
