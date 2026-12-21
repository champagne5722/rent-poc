// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DELIVERY_LINK_INVALID_MESSAGE } from '@/lib/sublease-consent-delivery/texts';
import { loadConsentLink, type PageLoad } from './api';
import ConsentLinkScreen, { DOWNLOAD_LABEL } from './ConsentLinkScreen';

// 附件二的下載頁（#1053）：載入、有效、無效、失敗四種畫面，與 API 回應的對應。

const CODE = 'A'.repeat(43);
const render = (load: PageLoad | null) => renderToStaticMarkup(createElement(ConsentLinkScreen, { code: CODE, load, onReload: () => undefined }));
const respond = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
afterEach(() => vi.unstubAllGlobals());

describe('附件二的下載頁', () => {
  it('有效的連結：寫出文件名稱、包租業者與地址，下載按鈕指到同一個碼的檔案', () => {
    const html = render({ kind: 'ready', view: { practice_name: '好室包租', property_address: '台北市大安區 1 號' } });
    for (const text of ['出租人同意轉租範圍、租賃期間及終止租約事由確認書', '好室包租', '台北市大安區 1 號', DOWNLOAD_LABEL]) expect(html).toContain(text);
    expect(html).toContain(`href="/api/sublease-consent/${CODE}/file"`);
  });

  it('無效：既有的連結失效畫面，沒有下載按鈕；失敗：請對方重新整理；載入中有進度標示', () => {
    const invalid = render({ kind: 'invalid', message: DELIVERY_LINK_INVALID_MESSAGE });
    expect(invalid).toContain('連結無法使用');
    expect(invalid).not.toContain(DOWNLOAD_LABEL);
    expect(render({ kind: 'failed' })).toContain('重新整理頁面');
    expect(render(null)).toContain('role="progressbar"');
  });

  it('載入中的朗讀文字三種公開頁都適用，不寫成確認頁', () => {
    const loading = render(null);
    expect(loading).toContain('aria-label="正在載入頁面"');
    expect(loading).not.toContain('確認頁');
  });

  it('次承租人第一次看到「出租人」時，寫出租人（屋主）', () => {
    const html = render({ kind: 'ready', view: { practice_name: '好室包租', property_address: '' } });
    expect(html).toContain('這是出租人（屋主）同意好室包租轉租的書面文件');
  });

  it('API 的回應：200 是有效，404 是無效，其他與缺欄位是失敗', async () => {
    respond(200, { data: { practice_name: 'x', property_address: '' } });
    expect(await loadConsentLink(CODE)).toEqual({ kind: 'ready', view: { practice_name: 'x', property_address: '' } });
    respond(404, { error: DELIVERY_LINK_INVALID_MESSAGE });
    expect(await loadConsentLink(CODE)).toEqual({ kind: 'invalid', message: DELIVERY_LINK_INVALID_MESSAGE });
    respond(500, {});
    expect(await loadConsentLink(CODE)).toEqual({ kind: 'failed' });
    respond(200, { data: {} });
    expect(await loadConsentLink(CODE)).toEqual({ kind: 'failed' });
  });
});
