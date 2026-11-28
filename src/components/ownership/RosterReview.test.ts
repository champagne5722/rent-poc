// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { OwnershipRosterReview } from '@/lib/types';
import RosterReview from './RosterReview';

// 審核台的所有權部唯讀顯示（MIL-223 畫面段）：已判定顯示記下的所有權部，被個案擋住顯示暫存的草稿。

const common = (status: 'recorded' | 'draft', presumed = false): OwnershipRosterReview => ({
  status,
  ownership_type: 'common',
  printed_on: '2026-11-20',
  rows: [
    { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, share_presumed: presumed, is_applicant: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
    { row_no: 2, registration_seq: null, holder_masked: '王○華', share_num: 1, share_den: 2, share_presumed: presumed, is_applicant: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
  ],
});

const render = (roster: OwnershipRosterReview) => renderToStaticMarkup(createElement(RosterReview, { roster }));

describe('RosterReview：已記錄', () => {
  const html = render(common('recorded'));

  it('顯示列印日期、共有的類型與列數', () => {
    expect(html).toContain('2026-11-20');
    expect(html).toContain('分別共有');
    expect(html).toContain('2 列');
  });

  it('每一列顯示登記次序、遮罩姓名與應有部分，申請人那一列用文字標示', () => {
    expect(html).toContain('王○明');
    expect(html).toContain('王○華');
    expect(html).toContain('0001');
    expect(html).toContain('1/2');
    expect(html.match(/<td>申請人<\/td>/g)).toHaveLength(1);
  });

  it('唯讀：沒有輸入框與按鈕', () => {
    expect(html).not.toContain('<input');
    expect(html).not.toContain('<button');
  });

  it('不是草稿，沒有草稿的說明', () => {
    expect(html).not.toContain('暫存草稿');
  });

  it('表格有說明文字，列標題有 scope', () => {
    expect(html).toContain('<caption>謄本的所有權部各列</caption>');
    expect(html).toContain('scope="col"');
    expect(html).toContain('scope="row"');
  });
});

describe('RosterReview：被個案擋住的草稿', () => {
  it('標題寫暫存草稿，並說明還沒套用到物件', () => {
    const html = render(common('draft'));
    expect(html).toContain('謄本的所有權部（暫存草稿）');
    expect(html).toContain('還沒套用到物件');
  });

  it('推定均等的列標明推定', () => {
    expect(render(common('recorded', true))).toContain('推定均等');
  });
});

describe('RosterReview：單獨所有', () => {
  it('顯示一列、1/1', () => {
    const html = render({
      status: 'recorded',
      ownership_type: 'sole',
      printed_on: '2026-11-20',
      rows: [{ row_no: 1, registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 1, share_presumed: false, is_applicant: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null }],
    });
    expect(html).toContain('單獨所有');
    expect(html).toContain('1/1');
    expect(html).toContain('1 列');
  });
});
