// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CREATE_CONTRACT_HREF } from '@/lib/nav';
import { NAV_LABEL } from '@/lib/nav/labels';
import CaseList from './CaseList';
import ContractList from './ContractList';

// 合約列表與案件列表沒有資料時的空狀態（#272）：寫明原因，動作是 default 的「前往物件」，連到物件列表。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/contracts',
}));

const GO_LABEL = `前往${NAV_LABEL.properties}`;

function expectGoToProperties(html: string) {
  const link = html.match(new RegExp(`<a href="${CREATE_CONTRACT_HREF}">(.*?)</a>`))?.[1] ?? '';
  expect(link).toContain(`<span>${GO_LABEL}</span>`);
  expect(link).toContain('ant-btn-default');
  expect(link).not.toContain('ant-btn-primary');
  expect(link).not.toContain('anticon');
  expect(html).not.toContain('ant-btn-primary');
  expect(html).not.toContain('建立合約');
}

describe('合約列表的空狀態', () => {
  const html = renderToStaticMarkup(createElement(ContractList, { contracts: [], progress: {}, displayCodes: {} }));

  it('文字寫明合約從物件往下建立', () => {
    expect(html).toContain('尚無合約。合約從物件往下建立。');
  });

  it('動作是 default 的「前往物件」，連到物件列表', () => {
    expectGoToProperties(html);
  });
});

describe('案件列表的空狀態', () => {
  const html = renderToStaticMarkup(createElement(CaseList, { rows: [] }));

  it('文字寫明案件從物件往下建立，先選一個已核對的物件', () => {
    expect(html).toContain('還沒有案件。案件從物件往下建立，先選一個已核對的物件。');
  });

  it('動作是 default 的「前往物件」，連到物件列表', () => {
    expectGoToProperties(html);
  });
});
