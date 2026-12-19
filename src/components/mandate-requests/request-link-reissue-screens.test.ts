// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { App as AntApp } from 'antd';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PracticeMandateRequest } from '@/lib/types';
import PracticeRequestDetail from './PracticeRequestDetail';
import RequestLinkPanel from './RequestLinkPanel';

// 一般申請的連結重新產生的入口（GitHub #253）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字與有沒有按鈕。
// 這裡看第一次渲染的結果：按下按鈕後的呼叫在 route 的測試（mandate-requests.link-reissue.route.test.ts）。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/',
}));

const ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';

const request = (extra: Partial<PracticeMandateRequest> = {}): PracticeMandateRequest => ({
  id: ID,
  kind: 'management',
  kind_label: '委託管理申請',
  status: 'pending_owner',
  created_at: '2026-11-30T02:00:00.000Z',
  deadline: '2026-12-07T02:00:00.000Z',
  submitted_at: null,
  withdrawn_at: null,
  accepted_at: null,
  manager_employment_id: null,
  closed_at: null,
  closed_by: null,
  draft: null,
  transcript_file_name: null,
  unit_count: null,
  units: [],
  ...extra,
});

function render(req: PracticeMandateRequest, extra: { canReissueLink?: boolean; isAdmin?: boolean } = {}): string {
  return renderToStaticMarkup(
    createElement(PracticeRequestDetail, {
      request: req,
      isAdmin: true,
      canDraft: true,
      candidates: [],
      managerName: null,
      managerCertificateNo: null,
      unitMarks: [],
      principal: { access: 'hidden' },
      cases: [],
      ...extra,
    }),
  );
}

const BUTTON = /<button[^>]*>\s*<span>重新產生連結<\/span>/;

describe('業者的申請詳情：重新產生連結', () => {
  it('待屋主確認，admin 與 staff 在「下一步」看到「重新產生連結」，旁邊有一句說明', () => {
    const html = render(request(), { canReissueLink: true });
    expect(html).toMatch(BUTTON);
    expect(html.match(/ant-btn-color-primary/g) ?? []).toHaveLength(1);
    expect(html).toContain('平台沒有保存連結本身，看不到舊連結。手上沒有連結時，請重新產生。');
    expect(html).toContain('等屋主確認並送出申請');
  });

  it('住宅包租申請同樣有按鈕', () => {
    expect(render(request({ kind: 'master_lease', kind_label: '住宅包租申請' }), { canReissueLink: true })).toMatch(BUTTON);
  });

  it('唯讀成員沒有按鈕，也沒有說明', () => {
    const html = render(request(), { canReissueLink: false });
    expect(html).not.toContain('重新產生連結');
    expect(html).not.toContain('看不到舊連結');
  });

  it('沒傳 canReissueLink 時預設沒有按鈕', () => {
    expect(render(request())).not.toContain('重新產生連結');
  });

  it('屋主已送出、已失效、已收回、已接受、未接受的申請沒有按鈕', () => {
    const sent = { submitted_at: '2026-12-01T02:00:00.000Z', unit_count: 1 };
    const cases: PracticeMandateRequest[] = [
      request({ status: 'pending_practice', ...sent }),
      request({ status: 'expired', deadline: null }),
      request({ status: 'withdrawn', withdrawn_at: '2026-12-02T02:00:00.000Z', ...sent }),
      request({ status: 'accepted', accepted_at: '2026-12-02T02:00:00.000Z', manager_employment_id: 'E1', ...sent }),
      request({ status: 'declined', closed_at: '2026-12-02T02:00:00.000Z', closed_by: 'practice', ...sent }),
    ];
    for (const c of cases) expect(render(c, { canReissueLink: true }), c.status).not.toMatch(BUTTON);
  });

  it('畫面沒有任何字提到屋主有沒有開過連結', () => {
    const html = render(request(), { canReissueLink: true });
    for (const leak of ['打開', '開啟', '綁定', '已使用']) expect(html, leak).not.toContain(leak);
  });

  it('元件不寫 inline style', () => {
    for (const file of ['PracticeRequestDetail.tsx', 'RequestLinkPanel.tsx']) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      expect(source, file).not.toMatch(/style=\{\{/);
    }
  });
});

describe('RequestLinkPanel', () => {
  const html = renderToStaticMarkup(
    createElement(
      AntApp,
      null,
      createElement(RequestLinkPanel, { url: 'https://example.test/request/ABC', kindLabel: '委託管理申請', deadline: '2026-12-07T02:00:00.000Z', hasDraft: true }),
    ),
  );

  it('不顯示網址文字；複製按鈕寫明給哪一位屋主的申請連結；QR code、失效時間與代填資料的說明還在，沒有寄信按鈕', () => {
    expect(html).not.toContain('https://example.test/request/ABC');
    expect(html).not.toContain('<input');
    expect(html).toContain('複製給屋主的申請連結');
    expect(html).toContain('<svg');
    expect(html).toContain('QR code');
    expect(html).toContain('連結有效到');
    expect(html).toContain('連結帶有你代填的物件資料');
    expect(html).not.toContain('寄');
  });

  it('有屋主稱呼時，按鈕寫那一位的名字', () => {
    const named = renderToStaticMarkup(
      createElement(AntApp, null, createElement(RequestLinkPanel, { url: 'https://example.test/request/ABC', kindLabel: '委託管理申請', deadline: null, ownerName: '王小明' })),
    );
    expect(named).toContain('複製給王小明的申請連結');
    expect(named).not.toContain('https://example.test/request/ABC');
  });
});
