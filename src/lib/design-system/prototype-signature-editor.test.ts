import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import SignatureEditorPrototype from '@/components/design-system-settings/SignatureEditorPrototype';
import { overlapWarning } from '@/lib/signature-layout';
import { storedSignatureFieldProblems } from '@/lib/signature-fields-check';
import { countFieldsBySeat } from '@/lib/signature-routing';
import { SAMPLE_CONTRACT_HREF, SIGNATURE_EDITOR_HREF, SIGNATURE_EDITOR_SITUATIONS, signatureEditorDemo, signatureEditorPrototype } from './prototype-signature-editor';

// 展示站的簽名框編輯器（#1536）：假資料，每一種狀況各示範一件事。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/' }));

const PAGES = 5;
const demoOf = signatureEditorDemo;
const codesOf = (state: string) => {
  const { fields, seats, contractType } = demoOf(state);
  return storedSignatureFieldProblems(fields, { pageCount: PAGES, seats, contractType }).map((p) => p.code);
};
const pageHtml = (state?: string, forbidden = false) => renderToStaticMarkup(createElement(SignatureEditorPrototype, { state, forbidden }));

describe('狀況', () => {
  it('每一種狀況有自己的網址；沒寫或不認得時是可以操作', () => {
    const { situations } = signatureEditorPrototype(undefined);
    if (!situations || !('options' in situations)) throw new Error('應只有一組切換');
    expect(situations.current).toBe('normal');
    expect(situations.options.map((o) => [o.label, o.href])).toEqual([
      ['可以操作', SIGNATURE_EDITOR_HREF],
      ['沒有簽名框', `${SIGNATURE_EDITOR_HREF}?state=empty`],
      ['資料很長', `${SIGNATURE_EDITOR_HREF}?state=long`],
      ['簽名框重疊', `${SIGNATURE_EDITOR_HREF}?state=overlap`],
      ['要刪除的簽名框', `${SIGNATURE_EDITOR_HREF}?state=stale`],
      ['唯讀', `${SIGNATURE_EDITOR_HREF}?state=readonly`],
      ['只看預覽', `${SIGNATURE_EDITOR_HREF}?state=preview`],
      ['載入中', `${SIGNATURE_EDITOR_HREF}?state=loading`],
      ['讀取失敗', `${SIGNATURE_EDITOR_HREF}?state=error`],
      ['預覽沒有更新', `${SIGNATURE_EDITOR_HREF}?state=refresh`],
    ]);
    expect(demoOf('不認得')).toEqual(demoOf('normal'));
  });

  it('可以操作：線上簽署，一位簽署人已有框，另一位還沒有', () => {
    const { method, readOnly, fields, seats, source } = demoOf('normal');
    expect([method, readOnly, source]).toEqual(['online', false, SAMPLE_CONTRACT_HREF]);
    expect(countFieldsBySeat(fields, seats!).map((c) => c.count).sort()).toEqual([0, 1]);
    expect(overlapWarning(fields)).toBeNull();
    expect(codesOf('normal')).toEqual([]);
  });

  it('沒有簽名框：一個框都沒有；資料很長：很長的合約，每位簽署人都有很多框；載入中：還沒有網址', () => {
    expect(demoOf('empty').fields).toEqual([]);
    const long = demoOf('long');
    expect(long.source).toBe(`${SAMPLE_CONTRACT_HREF}?content=long`);
    for (const { count } of countFieldsBySeat(long.fields, long.seats!)) expect(count).toBeGreaterThanOrEqual(10);
    expect(overlapWarning(long.fields)).toBeNull();
    expect(demoOf('loading').source).toBeNull();
  });

  it('簽名框重疊：有重疊的提示，沒有別的問題', () => {
    expect(overlapWarning(demoOf('overlap').fields)).toContain('重疊');
    expect(codesOf('overlap')).toEqual([]);
  });

  it('要刪除的簽名框：不在任何頁上與不是這份合約席位各一個', () => {
    expect(codesOf('stale')).toEqual(['signature_field_off_page', 'signature_field_unknown_seat']);
  });

  it('唯讀、還沒選簽署方式、讀取失敗', () => {
    expect(demoOf('readonly')).toMatchObject({ readOnly: true, method: 'online' });
    expect(demoOf('readonly').fields.length).toBeGreaterThan(0);
    expect(demoOf('preview')).toMatchObject({ readOnly: false, method: null });
    expect(demoOf('error').source).not.toBe(SAMPLE_CONTRACT_HREF);
  });

  it('預覽沒有更新：先讀得到示範合約，可以換成讀不到的網址；只有這個狀況有「換一份合約」', () => {
    expect(demoOf('refresh')).toMatchObject({ source: SAMPLE_CONTRACT_HREF, otherSource: `${SAMPLE_CONTRACT_HREF}/missing` });
    expect(demoOf('normal').otherSource).toBeUndefined();
  });
});

describe('畫面', () => {
  it('官方外框，標明假資料、操作不會存檔，一個 h1', () => {
    const html = pageHtml();
    expect(html).toContain('data-official');
    expect(html).toMatch(/data-slot="prototype-banner"[\s\S]*假資料[\s\S]*不會存檔/);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('載入合約 PDF');
    expect(html).toMatch(/data-slot="card-title"[^>]*>示範合約</);
  });

  it('可以操作時列出每位簽署人的簽名框數；唯讀與還沒選簽署方式時不列', () => {
    expect(pageHtml('normal')).toContain('aria-label="每位簽署人的簽名框"');
    for (const state of ['readonly', 'preview']) expect(pageHtml(state)).not.toContain('aria-label="每位簽署人的簽名框"');
  });

  it('不是平台營運者：只顯示原因，沒有編輯器', () => {
    const html = pageHtml('normal', true);
    expect(html).toContain('只有平台營運者身分能開啟');
    expect(html).not.toContain('載入合約 PDF');
  });

  it('每一種狀況都畫得出來', () => {
    for (const { id } of SIGNATURE_EDITOR_SITUATIONS) expect(pageHtml(id), id).toContain('data-slot="prototype-banner"');
  });
});
