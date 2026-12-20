// @vitest-environment node
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetManagement } from '@/lib/asset-detail/view';
import { demoAssetDetail } from '@/lib/demo-seed/mock-data/asset-detail';
import type { PropertyOwnershipRoster } from '@/lib/types';

// 資產詳情的物件管理入口（#1123 第 2、3、4 項）：封存、新增分租單位、所有權部。
// 專案沒有 DOM 測試環境，Radix 的對話框在伺服端渲染不出內容，所以封存的確認視窗換成直接展開的替身，記下按鈕的點擊處理。

const archiveSpy = vi.hoisted(() => vi.fn());
const refreshSpy = vi.hoisted(() => vi.fn());
const handlers = vi.hoisted(() => ({ action: [] as (() => void)[] }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: refreshSpy }) }));
vi.mock('@/lib/properties/archive-display', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/properties/archive-display')>()), requestArchive: archiveSpy }));
vi.mock('@/components/reui/ui/alert-dialog', () => {
  const box = (name: string) => {
    const Box = ({ children }: { children?: ReactNode }) => createElement('div', { 'data-part': name }, children);
    return Box;
  };
  return {
    AlertDialog: box('dialog'),
    AlertDialogTrigger: box('trigger'),
    AlertDialogContent: box('content'),
    AlertDialogHeader: box('header'),
    AlertDialogTitle: box('title'),
    AlertDialogDescription: box('description'),
    AlertDialogFooter: box('footer'),
    AlertDialogCancel: function Cancel({ children }: { children?: ReactNode }) {
      return createElement('button', { 'data-part': 'cancel' }, children);
    },
    AlertDialogAction: function Action({ children, onClick }: { children?: ReactNode; onClick?: () => void }) {
      if (onClick) handlers.action.push(onClick);
      return createElement('button', { 'data-part': 'action' }, children);
    },
  };
});

import AssetDetailNext from './AssetDetailNext';

const TODAY = '2026-12-17';
const ROSTER: PropertyOwnershipRoster = {
  ownership_type: 'common',
  printed_on: '2026-11-20',
  recorded: true,
  row_count: 2,
  rows: [
    { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
    { row_no: 2, registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, share_presumed: false, is_mine: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
  ],
};
const MANAGE: AssetManagement = { archived: false, canManage: true, canArchive: true, ownershipRoster: ROSTER };

const render = (management?: AssetManagement) => {
  const base = demoAssetDetail('lin@example.com' as never, 'RE-01', TODAY)!;
  return renderToStaticMarkup(createElement(AssetDetailNext, { detail: { ...base, ...(management ? { management } : {}) } as never }));
};

beforeEach(() => {
  archiveSpy.mockReset();
  refreshSpy.mockReset();
  handlers.action.length = 0;
});

describe('資產詳情的物件管理入口', () => {
  it('有管理權限的資料庫資產：動作列有「新增分租單位」與「封存」，頁面有所有權部', () => {
    const html = render(MANAGE);
    expect(html).toContain('新增分租單位');
    expect(html).toContain('>封存</button>');
    expect(html).toContain('aria-label="所有權部"');
    expect(html).toContain('你的這一列');
  });

  it('封存要先開確認視窗，視窗寫明後果與取消', () => {
    const html = render(MANAGE);
    expect(html).toContain('確定封存此物件？');
    expect(html).toContain('已建立的案件與合約不會取消');
    expect(html).toContain('取消');
  });

  it('示範資料沒有管理資料：沒有封存、新增分租單位與所有權部', () => {
    const html = render();
    expect(html).not.toContain('>封存</button>');
    expect(html).not.toContain('新增分租單位');
    expect(html).not.toContain('aria-label="所有權部"');
  });

  it('沒有 property.manage 權限：沒有兩個動作，所有權部仍可讀', () => {
    const html = render({ ...MANAGE, canManage: false, canArchive: false });
    expect(html).not.toContain('>封存</button>');
    expect(html).not.toContain('新增分租單位');
    expect(html).toContain('aria-label="所有權部"');
  });

  it('受託的物件唯讀：可以新增分租單位，不能封存', () => {
    const html = render({ ...MANAGE, canArchive: false });
    expect(html).toContain('新增分租單位');
    expect(html).not.toContain('>封存</button>');
  });

  it('已封存的物件：標示「已封存」，沒有兩個動作', () => {
    const html = render({ ...MANAGE, archived: true });
    expect(html).toContain('已封存');
    expect(html).not.toContain('>封存</button>');
    expect(html).not.toContain('確定封存此物件？');
    expect(html).not.toContain('新增分租單位');
  });

  it('受託的業者讀不到所有權部（null）：不畫區塊', () => {
    expect(render({ ...MANAGE, ownershipRoster: null })).not.toContain('aria-label="所有權部"');
  });

  it('確認封存後送出請求，成功重新載入頁面（頁首出現「已封存」）', async () => {
    archiveSpy.mockResolvedValue({ kind: 'archived' });
    render(MANAGE);
    expect(handlers.action).toHaveLength(1);
    handlers.action[0]!();
    await vi.waitFor(() => expect(refreshSpy).toHaveBeenCalled());
    expect(archiveSpy).toHaveBeenCalledWith(expect.any(String));
  });
});
