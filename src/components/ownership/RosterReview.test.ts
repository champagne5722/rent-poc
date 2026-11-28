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

// ---------------------------------------------------------------------------
// 登記日期、原因發生日期、登記原因（MIL-237 畫面段）

describe('RosterReview：登記資料', () => {
  const withData = (): OwnershipRosterReview => {
    const base = common('recorded');
    return {
      ...base,
      rows: [
        { ...base.rows[0], registered_on: '2020-05-01', cause_occurred_on: '2019-12-30', registration_reason: '繼承', registration_reason_other: null },
        { ...base.rows[1], registered_on: '2018-03-09', cause_occurred_on: null, registration_reason: '其他', registration_reason_other: '法院和解' },
      ],
    };
  };

  it('每一列顯示三項，標題用謄本上的名稱', () => {
    const html = render(withData());
    for (const text of ['2020-05-01', '2019-12-30', '繼承', '2018-03-09']) expect(html).toContain(text);
    expect(html.match(/<dt[^>]*>登記日期<\/dt>/g)).toHaveLength(2);
    expect(html.match(/<dt[^>]*>原因發生日期<\/dt>/g)).toHaveLength(2);
    expect(html.match(/<dt[^>]*>登記原因<\/dt>/g)).toHaveLength(2);
  });

  it('登記日期與原因發生日期並列，同一列的三項在同一個定義列表裡', () => {
    const html = render(withData());
    expect(html).toContain('aria-label="第 1 列的登記資料"');
    expect(html).toContain('aria-label="第 2 列的登記資料"');
    expect(html).toMatch(/登記日期[^]*?2020-05-01[^]*?原因發生日期[^]*?2019-12-30/);
  });

  it('選「其他」顯示「其他（文字）」', () => {
    expect(render(withData())).toContain('其他（法院和解）');
  });

  it('沒有值（null）的項目顯示「未記錄」', () => {
    const html = render(withData());
    // 第 2 列的原因發生日期是 null
    expect(html.match(/未記錄/g)).toHaveLength(1);
    expect(html).not.toContain('null');
  });

  it('三項都是 null：每一列三項都寫「未記錄」，不回填也不推測', () => {
    const html = render(common('recorded'));
    expect(html.match(/未記錄/g)).toHaveLength(6);
    expect(html).not.toContain('null');
    expect(html).not.toContain('undefined');
  });

  it('草稿與已記錄都顯示登記資料', () => {
    const html = render({ ...withData(), status: 'draft' });
    expect(html).toContain('2020-05-01');
    expect(html).toContain('暫存草稿');
  });

  it('固定提示只出現一次，不寫哪一個日期是所有權變動的日期', () => {
    for (const roster of [withData(), common('recorded'), common('draft')]) {
      const html = render(roster);
      expect(html.match(/所有權資料依平台核對謄本時所記，可能已有變動，以地政機關最新謄本為準。/g)).toHaveLength(1);
      expect(html).not.toMatch(/變動日|取得日|生效日|以登記日期為準|以原因發生日期為準/);
    }
  });

  it('唯讀：沒有輸入框與按鈕，也沒有 inline style', () => {
    const html = render(withData());
    expect(html).not.toContain('<input');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('style=');
  });

  it('單獨所有的一列也顯示登記資料', () => {
    const html = render({
      status: 'recorded',
      ownership_type: 'sole',
      printed_on: '2026-11-20',
      rows: [
        {
          row_no: 1,
          registration_seq: null,
          holder_masked: '王○明',
          share_num: 1,
          share_den: 1,
          share_presumed: false,
          is_applicant: true,
          registered_on: '2021-07-15',
          cause_occurred_on: '2021-06-01',
          registration_reason: '買賣',
          registration_reason_other: null,
        },
      ],
    });
    expect(html).toContain('2021-07-15');
    expect(html).toContain('買賣');
  });
});
