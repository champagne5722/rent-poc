// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PracticeRequestList } from '@/components/mandate-requests/RequestList';
import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import { resolveNavKey } from '@/lib/nav';
import { PROXY_STAGE_LABEL } from '@/lib/proxy-requests/stage';
import type { PracticeMandateRequest } from '@/lib/types';
import ProxyLinkReveal from './ProxyLinkReveal';
import { ProxyLinkDialogForm } from './ProxyLinkDialog';
import ProxyRequestDetail from './ProxyRequestDetail';
import ProxyRequestNewPage from './ProxyRequestNewPage';
import ProxyRequestNotFound from './ProxyRequestNotFound';
import ProxyStageTag from './ProxyStageTag';
import ProxyTranscriptForm from './ProxyTranscriptForm';
import type { ProxyRequestView } from '@/lib/proxy-requests/proxy-request-view';

// 代辦申請業者端畫面（MIL-258 畫面段甲）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字與狀態。
// 這裡看的是第一次渲染的結果：按下按鈕後的行為（呼叫 API、換階段）由 proxy-request-api 與 view 的純函式承擔。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/requests/proxy/new',
}));

const ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const OTHER_ID = '01HYYYYYYYYYYYYYYYYYYYYYYY';

const proxy = (extra: Partial<ProxyRequestView> = {}): ProxyRequestView => ({
  id: ID,
  kind: 'management',
  kind_label: '委託管理申請',
  stage: 'awaiting_owner',
  stage_label: PROXY_STAGE_LABEL.awaiting_owner,
  next_step: null,
  status: 'pending_owner',
  owner_name: '王小明',
  created_at: '2026-11-30T02:00:00.000Z',
  link_expires_at: '2026-12-07T02:00:00.000Z',
  link_revoked: false,
  has_transcript: true,
  ...extra,
});

const practiceRequest = (id: string, extra: Partial<PracticeMandateRequest> = {}): PracticeMandateRequest => ({
  id,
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
  draft: { name: '大安區兩房', address: '台北市大安區和平東路二段 100 號' },
  transcript_file_name: null,
  unit_count: null,
  units: [],
  ...extra,
});

const renderDetail = (view: ProxyRequestView) => renderToStaticMarkup(createElement(ProxyRequestDetail, { request: view }));

describe('建立頁（ProxyRequestNewPage）', () => {
  const html = renderToStaticMarkup(createElement(ProxyRequestNewPage, { creatableKinds: ['management', 'master_lease'] }));

  it('頁首、種類、屋主姓名、物件資料與謄本的區段都在，送出按鈕是原生的送出按鈕', () => {
    expect(html).toContain(`>${T.newTitle}<`);
    expect(html).toContain(T.kindSectionTitle);
    expect(html).toContain(T.ownerSectionTitle);
    expect(html).toContain(T.propertySectionTitle);
    expect(html).toContain(T.transcriptSectionTitle);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>(?:<span>)?建立代辦申請/);
  });

  it('屋主姓名必填，欄位有看得見的標籤；不收屋主的 email 與電話', () => {
    expect(html).toContain(T.ownerNameLabel);
    expect(html).toContain(T.ownerNameHint);
    expect(html).not.toContain('type="email"');
    expect(html).not.toContain('type="tel"');
  });

  it('隱私與法律效果的事實原文都在畫面上：登錄效力、占號、個資告知、連結的前提', () => {
    expect(html).toContain('只收屋主的姓名。不收屋主的 email 與電話。');
    expect(html).toContain('屋主確認後，這些資料才算登錄。確認前不佔建號。');
    expect(html).toContain('謄本必須傳完，才會產生確認連結。業者代傳不代表屋主同意個資告知。屋主確認後，平台才把謄本轉成屋主的謄本送核對。');
  });

  it('四段說明的位置：種類與屋主姓名的提示在各自欄位的提示區，物件資料與代傳謄本的註記在各自的卡片內', () => {
    const extra = (text: string) => new RegExp(`ant-form-item-extra[^>]*>(?:<[^>]+>)*${text}`);
    expect(html).toMatch(extra(T.kindHint));
    expect(html).toMatch(extra(T.ownerNameHint));
    const cards = html.split('ant-card-head-title').slice(1);
    const cardOf = (title: string) => cards.find((c) => c.startsWith(`">${title}<`));
    expect(cardOf(T.propertySectionTitle)).toContain(T.propertySectionNote);
    expect(cardOf(T.transcriptSectionTitle)).toContain(T.transcriptSectionNote);
    expect(cardOf(T.propertySectionTitle)).not.toContain(T.transcriptSectionNote);
  });

  it('種類欄位旁的提示原文在畫面上', () => {
    expect(html).toContain('只列貴公司已通過驗證的業別對應的種類。');
  });

  it('種類只列傳進來的種類', () => {
    expect(html).toContain('委託管理申請');
    expect(html).toContain('住宅包租申請');
    const only = renderToStaticMarkup(createElement(ProxyRequestNewPage, { creatableKinds: ['master_lease'] }));
    expect(only).toContain('住宅包租申請');
    expect(only).not.toContain('委託管理申請');
  });

  it('沒有 QR code，沒有寄信的功能', () => {
    expect(html).not.toMatch(/QR/i);
    expect(html).not.toContain('寄給屋主');
    expect(html).not.toContain('寄送');
  });

  it('沒有已驗證的業別時不顯示表單，說明要先完成業別的核對', () => {
    const empty = renderToStaticMarkup(createElement(ProxyRequestNewPage, { creatableKinds: [] }));
    expect(empty).toContain(T.noKindsDescription);
    expect(empty).toContain(T.noKindsAction);
    expect(empty).not.toContain('type="submit"');
  });
});

describe('確認連結的顯示（ProxyLinkReveal）', () => {
  const html = renderToStaticMarkup(
    createElement(ProxyLinkReveal, { url: 'https://example.test/proxy-confirm/CODE', ownerName: '王小明', expiresAt: '2026-12-07T02:00:00.000Z' }),
  );

  it('寫明只顯示這一次與平台不寄信，有複製按鈕', () => {
    expect(html).toContain(T.linkOnceTitle);
    expect(html).toContain(T.linkOnceDescription);
    expect(html).toContain('平台不寄信');
    expect(html).toContain('>取得王小明的確認連結<');
  });

  it('不顯示網址文字也沒有輸入框；顯示連結有效到哪一天', () => {
    expect(html).not.toContain('https://example.test/proxy-confirm/CODE');
    expect(html).not.toContain('CODE');
    expect(html).not.toContain('<input');
    expect(html).toContain('連結有效到 2026/12/07');
  });

  it('沒有 QR code', () => {
    expect(html).not.toMatch(/QR/i);
    expect(html).not.toContain('<canvas');
  });

  it('個資告知的確認流程與補填連結的說明原文都在卡片內容之後', () => {
    expect(html).toContain('屋主用手機打開連結，讀完個資告知後確認一次。');
    expect(html.indexOf('屋主用手機打開連結')).toBeGreaterThan(html.indexOf('連結有效到'));
    const contact = renderToStaticMarkup(
      createElement(ProxyLinkReveal, { url: 'https://example.test/proxy-contact/CODE', ownerName: '王小明', expiresAt: '2026-12-07T02:00:00.000Z', variant: 'contact' }),
    );
    expect(contact).toContain('>取得王小明的補填連結<');
    expect(contact).toContain('屋主打開連結，只填戶籍地址、通訊地址與聯絡電話。填完後連結立刻失效。平台不寄信，請自己把連結交給屋主。');
  });
});

describe('代傳謄本的表單（ProxyTranscriptForm）', () => {
  it('有謄本欄位與傳送按鈕，按鈕是原生的送出按鈕', () => {
    const html = renderToStaticMarkup(createElement(ProxyTranscriptForm, { requestId: ID, onUploaded: () => undefined }));
    expect(html).toContain('謄本檔案');
    expect(html).toContain('主張的所有權人');
    expect(html).toContain('謄本取得時間');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>(?:<span>)?傳送謄本/);
  });
});

describe('進度頁（ProxyRequestDetail）', () => {
  it('待屋主確認：顯示階段、下一步、屋主姓名，能重發與作廢連結', () => {
    const html = renderDetail(proxy());
    expect(html).toContain('待屋主確認');
    expect(html).toContain(T.nextAwaitingHeadline);
    expect(html).toContain(T.detailTitleOf('王小明'));
    expect(html).toContain(`>${T.reissueButton}<`);
    expect(html).toContain(`>${T.revokeButton}<`);
    expect(html).toContain('連結有效到');
    // 還沒有任何新連結時，不顯示連結區塊
    expect(html).not.toContain(T.linkOnceTitle);
    expect(html).toContain(T.linkActionsDescription);
  });

  it('待屋主確認、還沒代傳謄本：顯示傳謄本的表單，不顯示重發與作廢', () => {
    const html = renderDetail(proxy({ has_transcript: false }));
    expect(html).toContain(T.nextNoTranscriptHeadline);
    expect(html).toContain('還沒代傳謄本，屋主打不開連結。請先傳謄本，再重發連結。');
    expect(html).toContain('謄本檔案');
    expect(html).not.toContain(`>${T.reissueButton}<`);
    expect(html).not.toContain(`>${T.revokeButton}<`);
  });

  it('連結已作廢：能重發，不能再作廢，並說明連結已作廢', () => {
    const html = renderDetail(proxy({ link_revoked: true }));
    expect(html).toContain(T.nextRevokedHeadline);
    expect(html).toContain(T.linkRevokedNote);
    expect(html).toContain(`>${T.reissueButton}<`);
    expect(html).not.toContain(`>${T.revokeButton}<`);
  });

  it('屋主已確認、平台核對中：沒有連結動作，也沒有重新建立的按鈕', () => {
    const html = renderDetail(proxy({ stage: 'checking', stage_label: PROXY_STAGE_LABEL.checking }));
    expect(html).toContain('屋主已確認，平台核對中');
    expect(html).toContain(T.nextCheckingHeadline);
    expect(html).not.toContain(`>${T.reissueButton}<`);
    expect(html).not.toContain(`>${T.revokeButton}<`);
    expect(html).not.toContain(T.recreateButton);
  });

  it('核對未通過：顯示固定說明與「重新建立代辦申請」，按鈕連到建立頁', () => {
    const html = renderDetail(
      proxy({
        stage: 'check_failed',
        stage_label: PROXY_STAGE_LABEL.check_failed,
        next_step: '請重新建立一個代辦申請，並重新交給屋主確認連結',
      }),
    );
    expect(html).toContain('核對未通過');
    expect(html).toContain('請重新建立一個代辦申請，並重新交給屋主確認連結');
    expect(html).toContain(`>${T.recreateButton}<`);
    expect(html).toContain('href="/requests/proxy/new"');
    expect(html).not.toContain(`>${T.reissueButton}<`);
  });

  it('已失效：說明資料已清除，出口是重新建立，不能重發', () => {
    const html = renderDetail(proxy({ status: 'expired' }));
    expect(html).toContain('已失效');
    expect(html).toContain(T.nextExpiredDetail);
    expect(html).toContain(`>${T.recreateButton}<`);
    expect(html).not.toContain(`>${T.reissueButton}<`);
  });

  it('已送出：連到一般申請的詳情頁，接受與建案件都在那裡做', () => {
    const html = renderDetail(proxy({ stage: 'submitted', stage_label: PROXY_STAGE_LABEL.submitted, status: 'pending_practice' }));
    expect(html).toContain(`>${T.openRequestButton}<`);
    expect(html).toContain(`href="/requests/${ID}"`);
    expect(html).not.toContain(`>${T.reissueButton}<`);
  });

  it('每個階段的輸出都不暗示屋主有沒有開過連結、有沒有否認、核對未通過的原因', () => {
    const variants: ProxyRequestView[] = [
      proxy(),
      proxy({ has_transcript: false }),
      proxy({ link_revoked: true }),
      proxy({ stage: 'checking', stage_label: PROXY_STAGE_LABEL.checking }),
      proxy({ stage: 'check_failed', stage_label: PROXY_STAGE_LABEL.check_failed, next_step: '請重新建立一個代辦申請，並重新交給屋主確認連結' }),
      proxy({ stage: 'submitted', stage_label: PROXY_STAGE_LABEL.submitted, status: 'accepted' }),
      proxy({ status: 'expired' }),
    ];
    for (const variant of variants) {
      const html = renderDetail(variant);
      expect(html).not.toMatch(/開過|已開啟|已讀|已查看連結|否認|拒絕確認|個案|代辦帳號/);
    }
  });

  it('沒有 QR code，沒有寄信的功能', () => {
    for (const variant of [proxy(), proxy({ link_revoked: true })]) {
      const html = renderDetail(variant);
      expect(html).not.toMatch(/QR/i);
      expect(html).not.toContain('寄給屋主');
    }
  });
});

describe('作廢與重發的確認視窗（ProxyLinkDialogForm）', () => {
  const render = (kind: 'revoke' | 'reissue', error: string | null = null, pending = false) =>
    renderToStaticMarkup(createElement(ProxyLinkDialogForm, { kind, error, pending, onCancel: () => undefined, onSubmit: () => undefined }));

  it('作廢：說明舊連結立刻失效，送出是原生的送出按鈕，取消不是送出按鈕', () => {
    const html = render('revoke');
    expect(html).toContain(T.revokeDialogBody);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>(?:<span>)?作廢連結/);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>(?:<span>)?先不要/);
  });

  it('重發：說明舊連結立刻失效、新連結只顯示一次', () => {
    const html = render('reissue');
    expect(html).toContain(T.reissueDialogBody);
    expect(html).toContain('新連結只顯示一次');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>(?:<span>)?重發連結/);
  });

  it('失敗時顯示原因', () => {
    expect(render('revoke', '這份代辦申請的屋主已確認')).toContain('這份代辦申請的屋主已確認');
  });

  it('表單有名稱', () => {
    expect(render('revoke')).toContain(`aria-label="${T.revokeDialogTitle}"`);
  });
});

describe('申請列表（PracticeRequestList）', () => {
  const requests = [
    practiceRequest(ID),
    practiceRequest(OTHER_ID, { status: 'pending_practice', submitted_at: '2026-11-29T02:00:00.000Z', deadline: null }),
  ];

  it('代辦申請與一般申請列在同一份清單，代辦申請有標記、屋主姓名與階段', () => {
    const html = renderToStaticMarkup(
      createElement(PracticeRequestList, { requests, canCreate: true, proxyRequests: [proxy()] }),
    );
    expect(html).toContain(T.proxyTag);
    expect(html).toContain(T.ownerNameInList('王小明'));
    expect(html).toContain('待屋主確認');
    // 一般申請那一列沒有代辦標記：標記只出現一次
    expect(html.split(`>${T.proxyTag}<`).length - 1).toBe(1);
    expect(html).toContain(`href="/requests/${OTHER_ID}"`);
    expect(html).toContain(`href="/requests/proxy/${ID}"`);
  });

  it('已送出的代辦申請，查看連到一般申請的詳情頁', () => {
    const submitted = proxy({ stage: 'submitted', stage_label: PROXY_STAGE_LABEL.submitted, status: 'pending_practice', owner_contact: 'missing' });
    const html = renderToStaticMarkup(
      createElement(PracticeRequestList, { requests: [practiceRequest(ID, { status: 'pending_practice' })], canCreate: true, proxyRequests: [submitted] }),
    );
    expect(html).toContain(`href="/requests/${ID}"`);
    // 屋主確認過而且真的缺三項：進度頁是請屋主補填的入口（MIL-265、#1579）
    expect(html).toContain(`href="/requests/proxy/${ID}"`);
    expect(html).toContain(T.contactListLink);
  });

  it('已送出的委託管理代辦申請，屋主已填完三項：列表沒有補填連結（#1579）', () => {
    const submitted = proxy({ stage: 'submitted', stage_label: PROXY_STAGE_LABEL.submitted, status: 'pending_practice', owner_contact: 'filled' });
    const html = renderToStaticMarkup(
      createElement(PracticeRequestList, { requests: [practiceRequest(ID, { status: 'pending_practice' })], canCreate: true, proxyRequests: [submitted] }),
    );
    expect(html).toContain(`href="/requests/${ID}"`);
    expect(html).not.toContain(`href="/requests/proxy/${ID}"`);
    expect(html).not.toContain(T.contactListLink);
  });

  it('已送出的住宅包租代辦申請：沒有屋主聯絡資料的入口，因為不蒐集三項', () => {
    const submitted = proxy({ kind: 'master_lease', kind_label: '住宅包租申請', stage: 'submitted', stage_label: PROXY_STAGE_LABEL.submitted, status: 'pending_practice', owner_contact: 'not_needed' });
    const html = renderToStaticMarkup(
      createElement(PracticeRequestList, { requests: [practiceRequest(ID, { status: 'pending_practice' })], canCreate: true, proxyRequests: [submitted] }),
    );
    expect(html).not.toContain(`href="/requests/proxy/${ID}"`);
    expect(html).not.toContain(T.contactListLink);
  });

  it('有「替屋主建立代辦申請」的按鈕，連到建立頁，頁首只有一顆主要按鈕', () => {
    const html = renderToStaticMarkup(createElement(PracticeRequestList, { requests, canCreate: true, proxyRequests: [] }));
    expect(html).toContain(T.listCreateButton);
    expect(html).toContain('href="/requests/proxy/new"');
    expect(html.split('ant-btn-color-primary').length - 1).toBe(1);
  });

  it('代辦申請的查看按鈕帶屋主姓名，同名的按鈕分得出對象', () => {
    const html = renderToStaticMarkup(createElement(PracticeRequestList, { requests, canCreate: true, proxyRequests: [proxy()] }));
    expect(html).toContain(`aria-label="${T.viewProxyAria('王小明')}"`);
  });

  it('不給代辦申請的資料時，維持原本的列表：沒有標記，沒有入口', () => {
    const html = renderToStaticMarkup(createElement(PracticeRequestList, { requests, canCreate: true }));
    expect(html).not.toContain(T.proxyTag);
    expect(html).not.toContain(T.listCreateButton);
  });

  it('不論屋主有沒有開過連結，列表的輸出相同：階段只有四個值', () => {
    const stages = [
      proxy(),
      proxy({ stage: 'checking', stage_label: PROXY_STAGE_LABEL.checking }),
      proxy({ stage: 'check_failed', stage_label: PROXY_STAGE_LABEL.check_failed }),
    ];
    for (const view of stages) {
      const html = renderToStaticMarkup(createElement(PracticeRequestList, { requests: [practiceRequest(ID)], canCreate: true, proxyRequests: [view] }));
      expect(html).not.toMatch(/開過|已開啟|已讀|否認/);
    }
  });
});

describe('階段標籤（ProxyStageTag）與找不到的畫面', () => {
  it('標籤用階段名稱', () => {
    expect(renderToStaticMarkup(createElement(ProxyStageTag, { request: proxy() }))).toContain('待屋主確認');
    expect(renderToStaticMarkup(createElement(ProxyStageTag, { request: proxy({ status: 'expired' }) }))).toContain('已失效');
  });

  it('找不到時的畫面有返回列表的連結', () => {
    const html = renderToStaticMarkup(createElement(ProxyRequestNotFound));
    expect(html).toContain('找不到這份代辦申請');
    expect(html).toContain('href="/requests"');
  });
});

describe('路徑與文字', () => {
  it('建立頁與進度頁都在申請的路徑底下，側邊選單高亮「申請」', () => {
    expect(resolveNavKey('/requests/proxy/new')).toBe('requests');
    expect(resolveNavKey(`/requests/proxy/${ID}`)).toBe('requests');
  });

  it('文字常數每句 40 字以內，沒有 emoji、分號、破折號', () => {
    const strings: string[] = [];
    for (const value of Object.values(T)) {
      if (typeof value === 'string') strings.push(value);
      else strings.push(value('範例'));
    }
    for (const text of strings) {
      for (const sentence of text.split(/[。！？]/)) {
        expect(sentence.length, sentence).toBeLessThanOrEqual(40);
      }
      expect(text, text).not.toMatch(/[;；—–]|\p{Extended_Pictographic}/u);
    }
  });

  it('用詞照 GLOSSARY.md：不用「代理申請」與「業者代簽」。其他舊用詞由 raw-text-terms.lint.test.ts 守住', () => {
    const labels = readFileSync(join(__dirname, '../../lib/labels/proxy-request-labels.ts'), 'utf8');
    expect(labels).not.toMatch(/代理申請|業者代簽/);
  });

  it('畫面元件沒有 inline style，也不把確認連結寫進瀏覽器的儲存空間', () => {
    for (const file of [
      'ProxyRequestNewPage.tsx',
      'ProxyRequestDetail.tsx',
      'ProxyLinkReveal.tsx',
      'ProxyLinkDialog.tsx',
      'ProxyTranscriptForm.tsx',
      'ProxyStageTag.tsx',
      'proxy-request-api.ts',
    ]) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      expect(source, file).not.toMatch(/\bstyle=\{/);
      expect(source, file).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
      expect(source, file).not.toMatch(/console\.(log|error|warn)/);
    }
  });
});
