// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it } from 'vitest';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import { certificate } from '@/lib/inspection-certificates/certificate-fixtures';
import { CertificateSigningAidView, type CertificateSigningAidState } from './CertificateSigningAid';
import { InspectionCertificateSectionBody, type InspectionCertificateSectionBodyProps } from './InspectionCertificateSection';

// 點交證明送簽後的「取得簽署連結」（MIL-267）。任何環境都是同一個畫面，沒有模擬簽署（#982）。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。網路與狀態在 hook，這裡測它交給畫面的狀態。

const noop = () => undefined;
const BUTTON = '取得王大同的簽署連結';

const aid = (extra: Partial<CertificateSigningAidState> = {}): CertificateSigningAidState => ({
  info: { status: 'ready', info: { currentSigner: { role: 'party_b', name: '王大同' }, pendingCount: 3 } },
  outcome: null,
  linkLoading: false,
  onFetchLink: noop,
  ...extra,
});
const render = (state: CertificateSigningAidState) =>
  renderToStaticMarkup(createElement(AntApp, null, createElement(CertificateSigningAidView, { state })));
const controls = (html: string): string[] =>
  [...html.matchAll(/<(?:button|a)\b[^>]*>(.*?)<\/(?:button|a)>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ''));

/** 外層的 App 容器之外沒有任何內容。 */
const empty = (html: string) => html.replace(/^<div[^>]*ant-app[^>]*>/, '').replace(/<\/div>$/, '') === '';

describe('取得簽署連結', () => {
  it('按鈕寫出簽署人姓名，沒有模擬簽署與模擬拒簽，也沒有重寄通知', () => {
    const html = render(aid());
    expect(controls(html)).toEqual([BUTTON]);
    expect(html).not.toContain('模擬');
  });

  it('複製成功：回饋寫明是哪一位，role=status，畫面沒有網址與連結', () => {
    const html = render(aid({ outcome: { kind: 'copied', name: '王大同', message: '已複製王大同的簽署連結' } }));
    expect(html).toContain('已複製王大同的簽署連結');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('href=');
    expect(html).not.toContain('<input');
  });

  it('瀏覽器擋下複製：role=alert，寫明無法複製與原因，有「再試一次」，沒有重寄時不指向重寄，沒有網址', () => {
    const html = render(aid({ outcome: { kind: 'copy_blocked', name: '王大同', cause: 'denied', title: '無法複製王大同的簽署連結', message: '瀏覽器不允許寫入剪貼簿。請允許這個網站使用剪貼簿，再按「再試一次」。' } }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('無法複製王大同的簽署連結');
    expect(html).toContain('瀏覽器不允許寫入剪貼簿');
    expect(controls(html)).toEqual([BUTTON, '再試一次']);
    expect(html).not.toContain('重寄簽署通知');
    expect(html).not.toContain('href=');
    expect(html).not.toContain('<input');
  });

  it('取得失敗：role=alert，寫明原因與稍後再按', () => {
    const html = render(aid({ outcome: { kind: 'fetch_failed', message: '取得簽署連結失敗：沒有待簽方。請稍後再按一次。' } }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('沒有待簽方');
  });

  it('載入中時按鈕顯示載入狀態', () => {
    expect(render(aid({ linkLoading: true }))).toContain('ant-btn-loading');
  });
});

describe('沒有東西可以操作的狀態', () => {
  it('讀取中：不畫任何東西', () => {
    expect(empty(render(aid({ info: { status: 'loading' } })))).toBe(true);
  });

  it('讀不到簽署進度：寫出原因，沒有按鈕', () => {
    const html = render(aid({ info: { status: 'unavailable' } }));
    expect(html).toContain(CERTIFICATE_TEXT.signingUnavailable);
    expect(controls(html)).toEqual([]);
  });

  it('沒有當前簽署人（已全部簽完或任務不在簽署中）：不畫任何東西', () => {
    expect(empty(render(aid({ info: { status: 'ready', info: { currentSigner: null, pendingCount: 0 } } })))).toBe(true);
  });
});

describe('放進點交證明區塊', () => {
  const base: InspectionCertificateSectionBodyProps = {
    caseId: '01HZ0000000000000000000001',
    inspectionId: '01HZ0000000000000000000010',
    kind: 'move_in',
    caseKind: 'lease',
    caseState: 'active',
    canWrite: true,
    load: { status: 'ready', certificates: [certificate({ state: 'signing', sentAt: '2026-11-29T02:00:00.000Z' })] },
    busy: null,
    failure: null,
    send: null,
    actions: { onGenerate: noop, onSend: noop, onVoid: noop, onDismissFailure: noop },
  };
  const render2 = (extra: Partial<InspectionCertificateSectionBodyProps>) =>
    renderToStaticMarkup(createElement(AntApp, null, createElement(InspectionCertificateSectionBody, { ...base, ...extra })));

  it('簽署中而且能寫入：撤回旁邊有「取得簽署連結」', () => {
    const html = render2({ signingAid: aid() });
    expect(controls(html)).toEqual(['撤回', BUTTON]);
  });

  it('任何環境都沒有模擬簽署與模擬拒簽的按鈕（#982）', () => {
    expect(render2({ signingAid: aid() })).not.toContain('模擬');
  });

  it('案件進入結算中：簽署中的證明仍有', () => {
    expect(controls(render2({ signingAid: aid(), caseState: 'settling' }))).toContain(BUTTON);
  });

  it('不能寫入：沒有簽署連結', () => {
    expect(controls(render2({ signingAid: aid(), canWrite: false }))).toEqual([]);
  });

  it.each(['generated', 'completed', 'lapsed'] as const)('證明是 %s：沒有簽署連結', (state) => {
    const html = render2({ signingAid: aid(), load: { status: 'ready', certificates: [certificate({ state, lapseReason: state === 'lapsed' ? 'voided' : null })] } });
    expect(controls(html)).not.toContain(BUTTON);
  });

  it('沒有傳 signingAid：與沒有這個功能時相同', () => {
    expect(controls(render2({}))).toEqual(['撤回']);
  });
});
