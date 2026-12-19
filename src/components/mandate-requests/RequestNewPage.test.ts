// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Form } from 'antd';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MandateRequestCreated } from '@/lib/types';
import { GeneratedLinkView, RequestFormView, type FormValues, type Generated } from './RequestNewPage';

// 產生申請連結頁（#274，規格 #271）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面。
// 表單的勾選與失敗狀態由屬性帶入（RequestFormView），所以能渲染五種狀態：
// 沒有勾選、勾選代填、勾選代傳謄本、送出失敗、連結已產生。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/requests/new',
}));

const LINK_EXPIRY = '連結 7 天後失效。';
const DRAFT_HINT = '屋主確認前，這些資料不算登錄，不佔建號，別人查不到。7 天後連同連結一起失效。';
const TRANSCRIPT_NOTICE = '業者代傳謄本不代表屋主同意個資告知。屋主確認代填資料並同意後，平台才把謄本轉成屋主的謄本送核對。';
const NO_MAIL = '平台不寄信給屋主。請自己把連結或 QR code 交給屋主。';
const LEAVE_PAGE = '離開這一頁後不能再顯示連結，需要時重新產生';

function Harness(props: { withDraft: boolean; withTranscript: boolean; error: string | null }) {
  const [form] = Form.useForm<FormValues>();
  return createElement(RequestFormView, {
    form,
    creatableKinds: ['management', 'master_lease'],
    submitting: false,
    onFinish: () => undefined,
    ...props,
  });
}

const renderForm = (props: { withDraft?: boolean; withTranscript?: boolean; error?: string | null }) =>
  renderToStaticMarkup(createElement(Harness, { withDraft: false, withTranscript: false, error: null, ...props }));

const headings = (html: string) => [...html.matchAll(/<h([1-6])[^>]*>([^<]*)<\/h\1>/g)].map((m) => [m[1], m[2]]);
const h2s = (html: string) => headings(html).filter(([level]) => level === '2');
const alertCount = (html: string) => html.match(/class="ant-alert /g)?.length ?? 0;
const primaryCount = (html: string) => html.match(/ant-btn-color-primary/g)?.length ?? 0;
const cardCount = (html: string) => html.match(/class="ant-card /g)?.length ?? 0;

const created = {
  id: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
  kind: 'management',
  kind_label: '委託管理申請',
  link_path: '/request/abc',
  deadline: '2026-12-09T02:00:00.000Z',
  draft: null,
} as unknown as MandateRequestCreated;

const renderGenerated = (extra: Partial<Generated> = {}) =>
  renderToStaticMarkup(
    createElement(GeneratedLinkView, {
      generated: { created, url: 'https://example.test/request/abc', transcriptError: null, ...extra },
      onAgain: () => undefined,
    }),
  );

describe('狀態一：沒有勾選', () => {
  const html = renderForm({});

  it('標題是「產生申請連結」，上方有「返回申請」，不再是設定頁', () => {
    expect(html).toContain('<h1 class="type-page-title">產生申請連結</h1>');
    expect(html).toMatch(/<a[^>]*href="\/requests"[^>]*>(?:(?!<\/a>).)*返回申請/);
  });

  it('內容在一張沒有標題的卡片內，小標題是連續的 h2：申請的種類、代填物件資料（選填）', () => {
    expect(cardCount(html)).toBe(1);
    expect(html).not.toContain('ant-card-head');
    expect(headings(html)).toEqual([
      ['1', '產生申請連結'],
      ['2', '申請的種類'],
      ['2', '代填物件資料（選填）'],
    ]);
  });

  it('申請種類的單選群組用上方的小標題當名稱', () => {
    const id = html.match(/<h2 id="([^"]+)"[^>]*>申請的種類<\/h2>/)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`aria-labelledby="${id}"`);
    expect(html).toMatch(/role="radiogroup"/);
  });

  it('沒有提示框，primary 只有「產生申請連結」', () => {
    expect(alertCount(html)).toBe(0);
    expect(primaryCount(html)).toBe(1);
    expect(html).toMatch(/ant-btn-color-primary[^>]*>(?:(?!<\/button>).)*產生申請連結/);
  });

  it('申請種類與代填的提示是欄位提示，原文不改，不放在 Tooltip', () => {
    expect(html).toMatch(new RegExp(`ant-form-item-extra[^>]*>${LINK_EXPIRY}<`));
    expect(html).toMatch(new RegExp(`ant-form-item-extra[^>]*>${DRAFT_HINT}<`));
    expect(html.indexOf('申請的種類')).toBeLessThan(html.indexOf(LINK_EXPIRY));
    expect(html.indexOf('替屋主代填物件資料')).toBeLessThan(html.indexOf(DRAFT_HINT));
    expect(html).not.toContain('ant-tooltip');
  });

  it('已刪除的兩句介面說明不在畫面上', () => {
    expect(html).not.toContain('只列貴公司已通過驗證的業別對應的種類');
    expect(html).not.toContain('先替屋主填好房子的資料');
  });

  it('沒有常駐的說明段落，也沒有謄本限制', () => {
    expect(html).not.toContain(TRANSCRIPT_NOTICE);
    expect(html).not.toContain('ant-typography-secondary');
  });

  it('「取消」是 default，在送出鈕右側，連到申請列表，不是 button 包 a', () => {
    const cancel = html.match(/<a [^>]*>(?:(?!<\/a>).)*取 消<\/span><\/a>/);
    expect(cancel?.[0]).toContain('href="/requests"');
    expect(cancel?.[0]).toContain('ant-btn-default');
    expect(html.indexOf('產生申請連結</span></button>')).toBeLessThan(html.lastIndexOf('取 消'));
  });
});

describe('狀態二：勾選代填物件資料', () => {
  const html = renderForm({ withDraft: true });

  it('展開代填欄位與「建號」，多一個「代傳謄本（選填）」小標題，仍是一張卡片，標題層級連續沒有 h5', () => {
    expect(cardCount(html)).toBe(1);
    expect(h2s(html)).toEqual([
      ['2', '申請的種類'],
      ['2', '代填物件資料（選填）'],
      ['2', '建號'],
      ['2', '代傳謄本（選填）'],
    ]);
    expect(headings(html).map(([level]) => level)).not.toContain('5');
    expect(html).toContain('title="物件名稱"');
    expect(html).toContain('title="完整地址"');
  });

  it('沒有提示框，primary 一顆，三段事實都是欄位提示，個資限制常駐在「代傳這個物件的謄本」底下', () => {
    expect(alertCount(html)).toBe(0);
    expect(primaryCount(html)).toBe(1);
    for (const text of [LINK_EXPIRY, DRAFT_HINT, TRANSCRIPT_NOTICE]) expect(html).toMatch(new RegExp(`ant-form-item-extra[^>]*>${text}<`));
    expect(html.indexOf('代傳這個物件的謄本')).toBeLessThan(html.indexOf(TRANSCRIPT_NOTICE));
  });
});

describe('狀態三：勾選代傳謄本', () => {
  const html = renderForm({ withDraft: true, withTranscript: true });

  it('頁首下沒有提示框，個資限制只出現一次，在勾選項底下', () => {
    expect(alertCount(html)).toBe(0);
    expect(html.split(TRANSCRIPT_NOTICE)).toHaveLength(2);
    expect(html.indexOf('代傳這個物件的謄本')).toBeLessThan(html.indexOf(TRANSCRIPT_NOTICE));
  });

  it('展開謄本欄位，小標題與 primary 數量不變，三段事實原文都在', () => {
    expect(h2s(html)).toHaveLength(4);
    expect(html).toContain('謄本檔案');
    expect(primaryCount(html)).toBe(1);
    for (const text of [LINK_EXPIRY, DRAFT_HINT, TRANSCRIPT_NOTICE]) expect(html).toContain(text);
  });

  it('沒有勾選代填時，代傳謄本的區塊不存在，個資限制也不出現', () => {
    const hidden = renderForm({ withDraft: false, withTranscript: true });
    expect(alertCount(hidden)).toBe(0);
    expect(hidden).not.toContain(TRANSCRIPT_NOTICE);
  });
});

describe('狀態四：送出失敗', () => {
  it('沒有勾選謄本：一個 error 提示框，只有失敗訊息', () => {
    const html = renderForm({ error: '網路發生問題。請檢查連線後再按一次。' });
    expect(alertCount(html)).toBe(1);
    expect(html).toContain('ant-alert-error');
    expect(html.split('網路發生問題。請檢查連線後再按一次。')).toHaveLength(2);
    expect(html).not.toContain('產生連結失敗');
    expect(html).not.toContain('ant-alert-description');
    expect(primaryCount(html)).toBe(1);
  });

  it('提示框能被程式聚焦（tabindex -1），失敗訊息在頁首下、卡片之前，仍是 role=alert', () => {
    const html = renderForm({ error: '網路發生問題。請檢查連線後再按一次。' });
    expect(html).toMatch(/<div tabindex="-1"><div[^>]*class="ant-alert [^"]*"[^>]*role="alert"|<div tabindex="-1"><div[^>]*role="alert"/);
    expect(html.indexOf('type-page-title')).toBeLessThan(html.indexOf('tabindex="-1"'));
    expect(html.indexOf('tabindex="-1"')).toBeLessThan(html.indexOf('ant-card'));
  });

  it('勾選謄本時失敗：仍然只有一個提示框（失敗訊息），個資限制在欄位提示，表單內容保留', () => {
    const html = renderForm({ withDraft: true, withTranscript: true, error: '產生連結失敗。請檢查欄位後再按一次。' });
    expect(alertCount(html)).toBe(1);
    expect(html).toContain('ant-alert-error');
    expect(html).not.toContain('件事需要處理');
    expect(html.split('產生連結失敗。請檢查欄位後再按一次。')).toHaveLength(2);
    expect(html.split(TRANSCRIPT_NOTICE)).toHaveLength(2);
    expect(h2s(html)).toHaveLength(4);
    expect(html).toContain('謄本檔案');
    expect(primaryCount(html)).toBe(1);
    for (const text of [LINK_EXPIRY, DRAFT_HINT]) expect(html).toContain(text);
  });
});

describe('狀態五：連結已產生', () => {
  it('只有一個提示框：沒有謄本警告時兩項，依序是離開頁面、平台不寄信', () => {
    const html = renderGenerated();
    expect(alertCount(html)).toBe(1);
    expect(html).toContain('有 2 件事要注意');
    expect(html).not.toContain('需要處理');
    expect(html.indexOf(LEAVE_PAGE)).toBeLessThan(html.indexOf(NO_MAIL));
    expect(html).not.toContain('謄本沒有送出');
  });

  it('有謄本警告時三項依序：離開頁面、謄本沒有送出、平台不寄信', () => {
    const html = renderGenerated({ transcriptError: '謄本上傳失敗' });
    expect(alertCount(html)).toBe(1);
    expect(html).toContain('有 3 件事要注意');
    const order = [LEAVE_PAGE, '代填的物件資料已存下，謄本沒有送出', '謄本上傳失敗。需要代傳謄本時，請重新產生連結。', NO_MAIL].map((t) => html.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('primary 只有「複製給屋主的申請連結」，連結有效期維持原樣，卡片標題「給屋主的連結」在，平台不寄信只出現一次', () => {
    const html = renderGenerated();
    expect(primaryCount(html)).toBe(1);
    expect(html).toMatch(/ant-btn-color-primary[^>]*>(?:(?!<\/button>).)*複製給屋主的申請連結/);
    expect(html).toContain('連結有效到');
    expect(html.split(NO_MAIL)).toHaveLength(2);
    expect(html).toContain('給屋主的連結');
  });
});

describe('欄位驗證失敗與送出失敗的焦點', () => {
  // 捲動與焦點要 DOM 才看得到，這裡檢查原始碼有設定；行為由預覽複查
  const source = readFileSync(join(__dirname, 'RequestNewPage.tsx'), 'utf8');

  it('欄位驗證失敗時捲到第一個錯誤欄位並聚焦，不再跳一閃而過的訊息', () => {
    expect(source).toContain("scrollToFirstError={{ focus: true, block: 'center' }}");
    expect(source).not.toContain('欄位有誤，請修正後再按一次');
  });

  it('送出失敗後把提示框移焦點（focus 會捲進可視範圍）', () => {
    // 聚焦的做法抽到共用元件 FocusOnShow（#275）：頁面用它包提示框，元件在 trigger 改變時呼叫 focus()
    expect(source).toMatch(/<FocusOnShow trigger=\{error\}>/);
    expect(readFileSync(join(__dirname, '../page/FocusOnShow.tsx'), 'utf8')).toMatch(/ref\.current\?\.focus\(\)/);
  });
});
