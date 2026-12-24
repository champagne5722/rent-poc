// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailAbandon, CaseDetailView } from '@/lib/case-detail/view';
import CaseDetailNext from './CaseDetailNext';
import { signingLease } from './test-fixtures';

// 新版案件詳情的放棄案件（#1049）：位置在概況最後，只給主辦組織，每個頁籤至多一顆 primary。

// 官方外框讀目前的網址（側欄反白），頁籤讀網址的 tab 參數（#1394）
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }), usePathname: () => '/cases/C1', useSearchParams: () => new URLSearchParams() }));

const base = signingLease();
const render = (abandon: CaseDetailAbandon | undefined, over: Partial<CaseDetailView> = {}) =>
  renderToStaticMarkup(createElement(CaseDetailNext, { detail: { ...base, scope: 'host', ...(abandon ? { abandon } : {}), ...over } }));
const primaries = (html: string) => html.match(/data-slot="button"[^>]*data-variant="default"/g) ?? [];

describe('概況的放棄案件', () => {
  it('草稿：放在概況最後，在文件項目與案件成員之後', () => {
    const html = render({ mode: 'abandon', draft: true }, { members: [{ id: 'M1', relationLabel: '承租人', name: '林小華', email: null, joinedOn: '2026-12-01', active: true }] });
    const abandon = html.indexOf('aria-label="放棄案件"');
    expect(abandon).toBeGreaterThan(-1);
    expect(abandon).toBeGreaterThan(html.indexOf('aria-label="案件成員"'));
    // 改寫（#1394）：官方外觀的分區用標題的 id 命名
    expect(abandon).toBeGreaterThan(html.indexOf('aria-labelledby="detail-signing"'));
    expect(html.indexOf('aria-labelledby="detail-signing"')).toBeGreaterThan(-1);
    expect(html.indexOf('aria-label="放棄案件"', abandon + 1)).toBe(-1);
  });

  it('沒有帶入口（沒有權限、已放棄、非草稿或簽署中）：畫面沒有「放棄案件」', () => {
    expect(render(undefined)).not.toContain('放棄案件');
  });

  it('案件成員（scope 是 member）看不到，即使資料裡帶了', () => {
    expect(render({ mode: 'abandon', draft: true }, { scope: 'member' })).not.toContain('放棄案件');
  });

  it('放棄案件不是 primary：每個畫面的 primary 數量不因它增加', () => {
    for (const abandon of [{ mode: 'abandon', draft: true }, { mode: 'withdraw_first' }, { mode: 'abandon_completed' }] as const) {
      expect(primaries(render(abandon, { mainAction: undefined }))).toHaveLength(0);
    }
  });
});
