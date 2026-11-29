// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  STATUS_ANNEX_NOTE_MAX,
  STATUS_ANNEX_STATUS_LABELS,
  defaultManagementStatusAnnex,
  defaultStatusAnnex,
  type StatusAnnex,
} from '@/lib/status-annex';
import StatusAnnexEditor, { defaultStatusOptions } from './StatusAnnexEditor';
import { managementStatusOptions } from './management/management-status-options';

// 現況確認書的共用編輯表格（MIL-212 畫面段甲）。租賃的現況確認附件與委託管理的現況確認書共用一份，
// 租賃那一邊的行為不變：三種狀態、用字取自共用的狀態用字、有瑕疵的列備註必填。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面。

const render = (annex: StatusAnnex, statusOptionsOf?: Parameters<typeof StatusAnnexEditor>[0]['statusOptionsOf']) =>
  renderToStaticMarkup(createElement(StatusAnnexEditor, { annex, onChange: () => undefined, statusOptionsOf }));

describe('租賃的現況確認附件（預設選項）', () => {
  it('每一列有項目名稱、狀態與備註，無障礙名稱帶項目名稱', () => {
    const annex = defaultStatusAnnex();
    const html = render(annex);
    for (const row of annex.rows) {
      expect(html).toContain(row.label);
      expect(html).toContain(`aria-label="${row.label}的狀態"`);
      expect(html).toContain(`aria-label="${row.label}的備註"`);
    }
    expect(html).toContain('請選擇');
    expect(html).toMatch(new RegExp(`maxlength="${STATUS_ANNEX_NOTE_MAX}"`, 'i'));
  });

  it('預設選項是三種狀態，用字取自共用的狀態用字', () => {
    expect(defaultStatusOptions()).toEqual([
      { value: 'normal', label: STATUS_ANNEX_STATUS_LABELS.normal },
      { value: 'defect', label: STATUS_ANNEX_STATUS_LABELS.defect },
      { value: 'not_applicable', label: STATUS_ANNEX_STATUS_LABELS.not_applicable },
    ]);
  });

  it('有瑕疵的列備註提示必填，其他列選填', () => {
    const annex = defaultStatusAnnex();
    annex.rows[0] = { ...annex.rows[0], status: 'defect', note: '' };
    const html = render(annex);
    expect(html).toContain('placeholder="必填"');
    expect(html).toContain('placeholder="選填"');
    expect(html).toContain('ant-input-status-error');
  });

  it('租賃畫面用共用的編輯表格，沒有自己的複本，也沒有傳狀態選項', () => {
    const source = readFileSync(join(process.cwd(), 'src/components/contract-wizard/lease/LeaseWizardUi.tsx'), 'utf8');
    expect(source).toContain("import StatusAnnexEditor from '../StatusAnnexEditor'");
    expect(source).not.toContain('function StatusAnnexEditor');
    expect(source).toMatch(/<StatusAnnexEditor annex=\{statusAnnex\} onChange=\{changeStatusAnnex\} \/>/);
  });
});

describe('委託管理的現況確認書（依項目的狀態選項）', () => {
  it('沒有「有瑕疵」用字的項目不能選有瑕疵', () => {
    const layout = managementStatusOptions({ id: 'layout' });
    expect(layout.map((o) => o.value)).toEqual(['normal', 'not_applicable']);
    expect(layout.map((o) => o.label)).toEqual(['已記載', '不適用']);
  });

  it('有瑕疵用字依項目不同', () => {
    expect(managementStatusOptions({ id: 'illegal_structure' }).map((o) => o.label)).toEqual(['無', '有', '不適用']);
    expect(managementStatusOptions({ id: 'fire_safety' }).map((o) => o.label)).toEqual(['已設置', '未設置', '不適用']);
    expect(managementStatusOptions({ id: 'fees' }).map((o) => o.label)).toEqual(['已記載', '有積欠', '無管理委員會']);
  });

  it('不認得的項目退回共用的三種狀態', () => {
    expect(managementStatusOptions({ id: 'unknown' })).toEqual(defaultStatusOptions());
  });

  it('十二項都渲染出來，每列有狀態與備註的無障礙名稱', () => {
    const annex = defaultManagementStatusAnnex();
    const html = render(annex, managementStatusOptions);
    expect(annex.rows).toHaveLength(12);
    for (const row of annex.rows) expect(html).toContain(`aria-label="${row.label}的狀態"`);
  });
});
