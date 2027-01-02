import { describe, expect, it } from 'vitest';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { OVERVIEW_HEADING, overviewTables } from './showcase-view';

// 設計系統展示站（#1132）總覽的資料：內容與順序。畫面由 DesignSystemOverview 的測試驗。

describe('總覽', () => {
  const [table, ...rest] = overviewTables();

  it('一張表，一列一頁，列出每一個應用組合與原型', () => {
    expect(rest).toEqual([]);
    expect(table.rows.map((r) => [r.values.title, r.href])).toEqual([
      ['外框', `${DESIGN_SYSTEM_HREF}/compositions/shell`],
      ['資料列表', `${DESIGN_SYSTEM_HREF}/compositions/list`],
      ['案件列表', `${DESIGN_SYSTEM_HREF}/prototypes/cases`],
      ['案件詳情', `${DESIGN_SYSTEM_HREF}/prototypes/cases/case-1`],
      ['屋主看包租案件', `${DESIGN_SYSTEM_HREF}/prototypes/case-owner-view`],
      ['資產主頁', `${DESIGN_SYSTEM_HREF}/prototypes/asset-home`],
      ['賣掉這棟', `${DESIGN_SYSTEM_HREF}/prototypes/asset-sale`],
      ['現金帳', `${DESIGN_SYSTEM_HREF}/prototypes/asset-money`],
      ['記一筆', `${DESIGN_SYSTEM_HREF}/prototypes/asset-entry`],
      ['文件', `${DESIGN_SYSTEM_HREF}/prototypes/asset-docs`],
      ['正在辦的事', `${DESIGN_SYSTEM_HREF}/prototypes/asset-matters`],
      ['登錄物件', `${DESIGN_SYSTEM_HREF}/prototypes/properties/new`],
      ['新增案件', `${DESIGN_SYSTEM_HREF}/prototypes/cases/new`],
      ['簽名框編輯器', `${DESIGN_SYSTEM_HREF}/prototypes/signature-editor`],
      ['只有一位管理員的提醒', `${DESIGN_SYSTEM_HREF}/prototypes/second-admin`],
      ['紙本簽署確認頁', `${DESIGN_SYSTEM_HREF}/prototypes/paper-confirm`],
    ]);
  });

  it('不列品牌色的設定頁：它只影響還沒換成官方外觀的後台頁', () => {
    for (const row of table.rows) expect(row.href).not.toMatch(/\/tokens$/);
  });

  it('每一列有種類與說明，種類都能篩選', () => {
    for (const row of table.rows) {
      expect(table.facets[0].options).toContain(row.values.kind);
      expect(row.values.summary).toBeTruthy();
    }
  });

  it('畫面上的字沒有程式檔位置與檢查代號', () => {
    expect(JSON.stringify([OVERVIEW_HEADING, table.rows.map((r) => r.values)])).not.toMatch(/src\/|\.tsx|\bG\d+\b|eslint|\.test\.ts/);
  });
});
