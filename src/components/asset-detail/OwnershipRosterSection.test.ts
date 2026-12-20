// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PropertyOwnershipRoster } from '@/lib/types';
import OwnershipRosterSection from './OwnershipRosterSection';

// 資產詳情的所有權部區塊（MIL-223 畫面段，#1123 第 3 項補回舊物件頁的區塊）。

const render = (roster: PropertyOwnershipRoster | null) => renderToStaticMarkup(createElement(OwnershipRosterSection, { roster }));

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

describe('資產詳情的所有權部區塊', () => {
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

// ---------------------------------------------------------------------------
// 登記日期、原因發生日期、登記原因（MIL-237 畫面段）

describe('物件頁的所有權部區塊：登記資料', () => {
  const NOTICE = '所有權資料依平台核對謄本時所記，可能已有變動，以地政機關最新謄本為準。';
  const soleRow = (patch: Partial<PropertyOwnershipRoster['rows'][number]> = {}): PropertyOwnershipRoster['rows'][number] => ({
    row_no: 1,
    registration_seq: null,
    holder_masked: '王○明',
    share_num: 1,
    share_den: 1,
    share_presumed: false,
    is_mine: true,
    registered_on: null,
    cause_occurred_on: null,
    registration_reason: null,
    registration_reason_other: null,
    ...patch,
  });
  const mineWithData = (): PropertyOwnershipRoster => ({
    ...joint,
    rows: [{ ...joint.rows[0], registered_on: '2020-05-01', cause_occurred_on: '2019-12-30', registration_reason: '繼承', registration_reason_other: null }, joint.rows[1], joint.rows[2]],
  });

  it('自己那一列有值：顯示三項', () => {
    const html = render(mineWithData());
    for (const text of ['登記日期', '原因發生日期', '登記原因', '2020-05-01', '2019-12-30', '繼承']) expect(html).toContain(text);
    expect(html).toContain('aria-label="第 1 列的登記資料"');
  });

  it('別人的列是 null：不顯示欄位，也不寫「未記錄」', () => {
    const html = render(mineWithData());
    expect(html).not.toContain('aria-label="第 2 列的登記資料"');
    expect(html).not.toContain('aria-label="第 3 列的登記資料"');
    expect(html.match(/<dl/g)).toHaveLength(1);
    expect(html).not.toContain('未記錄');
  });

  it('自己那一列三項都是 null：三項都寫「未記錄」，別人的列沒有欄位', () => {
    const html = render(joint);
    expect(html.match(/<dl/g)).toHaveLength(1);
    expect(html.match(/未記錄/g)).toHaveLength(3);
    expect(html).toContain('aria-label="第 1 列的登記資料"');
    expect(html).not.toContain('aria-label="第 2 列的登記資料"');
  });

  it('自己那一列只有部分值：沒有的項目寫「未記錄」，有的照顯示', () => {
    const roster: PropertyOwnershipRoster = { ...joint, rows: [{ ...joint.rows[0], registered_on: '2020-05-01', registration_reason: '買賣' }, joint.rows[1], joint.rows[2]] };
    const html = render(roster);
    expect(html).toContain('2020-05-01');
    expect(html).toContain('買賣');
    expect(html.match(/未記錄/g)).toHaveLength(1);
  });

  it('選「其他」顯示「其他（文字）」', () => {
    const roster: PropertyOwnershipRoster = { ...joint, rows: [{ ...joint.rows[0], registration_reason: '其他', registration_reason_other: '法院和解' }, joint.rows[1], joint.rows[2]] };
    expect(render(roster)).toContain('其他（法院和解）');
  });

  it('別人的列回應有值時，只顯示有值的項目，不補「未記錄」也不補其他來源的值', () => {
    const roster: PropertyOwnershipRoster = { ...joint, rows: [joint.rows[0], { ...joint.rows[1], registered_on: '2024-01-02' }, joint.rows[2]] };
    const html = render(roster);
    expect(html).toContain('2024-01-02');
    const second = html.slice(html.indexOf('aria-label="第 2 列的登記資料"'));
    const list = second.slice(0, second.indexOf('</dl>'));
    expect(list).toContain('登記日期');
    expect(list).not.toContain('未記錄');
    expect(list).not.toContain('原因發生日期');
    expect(list).not.toContain('登記原因');
  });

  it('列印日期是 null（所有權變更後留下來的共有人）：沒有日期字樣，自己那一列照常顯示「未記錄」', () => {
    const html = render({ ...joint, printed_on: null });
    expect(html).not.toContain('null');
    expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(html.match(/未記錄/g)).toHaveLength(3);
  });

  it('固定提示在每個區塊只出現一次，不寫哪一個日期是所有權變動的日期', () => {
    const sole: PropertyOwnershipRoster = { ownership_type: 'sole', printed_on: '2026-11-20', recorded: true, row_count: 1, rows: [soleRow()] };
    for (const roster of [joint, mineWithData(), sole, { ...sole, recorded: false }]) {
      const html = render(roster);
      expect(html.split(NOTICE).length - 1).toBe(1);
      expect(html).not.toMatch(/變動日|取得日|生效日|以登記日期為準|以原因發生日期為準/);
    }
  });

  it('提示文字不提到其他共有人有沒有加入平台', () => {
    expect(render(mineWithData())).not.toMatch(/已加入|未加入|尚未加入|平台上|邀請|組織/);
  });

  it('單獨所有（已記錄）：不列表，顯示自己那一列的登記資料', () => {
    const html = render({ ownership_type: 'sole', printed_on: '2026-11-20', recorded: true, row_count: 1, rows: [soleRow({ registered_on: '2021-07-15', registration_reason: '買賣' })] });
    expect(html).not.toContain('<table');
    expect(html).toContain('2021-07-15');
    expect(html).toContain('買賣');
    expect(html.match(/未記錄/g)).toHaveLength(1);
  });

  it('單獨所有（沒有記錄謄本）：不顯示登記資料', () => {
    const html = render({ ownership_type: 'sole', printed_on: null, recorded: false, row_count: 1, rows: [soleRow()] });
    expect(html).not.toContain('<dl');
    expect(html).not.toContain('未記錄');
  });

  it('沒有 inline style', () => {
    expect(render(mineWithData())).not.toContain('style=');
  });
});
