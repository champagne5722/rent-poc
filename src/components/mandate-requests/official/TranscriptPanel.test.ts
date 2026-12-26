// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TRANSCRIPT_ACCEPT, TRANSCRIPT_FILE_RULE_TEXT, TRUST_FIELD_MAX } from '@/lib/ownership/forms';
import type { PropertyOwnership } from '@/lib/types';
import { OwnershipView, TrustFields } from './TranscriptPanel';

// 謄本區塊的各種狀態（#1538）。看第一次渲染的標記；欄位檢查與送件結果的判讀由 src/lib/ownership/transcript-client.test.ts 驗。

const base: PropertyOwnership = {
  property_id: 'P1',
  verification_status: 'pending_verification',
  node_status: null,
  messages: [],
  verified_note: null,
  checked_at: null,
  holder_masked: null,
  submission: null,
  submission_count: 0,
  has_key: true,
  can_submit: true,
  consent: { notice_type: 'transcript', version: 3, title: '謄本個資告知', text: '第一行\n第二行', agreed: false },
} as unknown as PropertyOwnership;

const submission = { seq: 2, claimed_owner_name: '王小明', acquired_at: '2026-12-01T00:00:00.000Z', file_name: 'a.pdf', byte_size: 2048, submitted_at: '2026-12-02T02:00:00.000Z', trust: null } as unknown as PropertyOwnership['submission'];

const render = (extra: Partial<PropertyOwnership>, registrationStep?: 'awaiting_transcript' | 'under_review' | 'failed') =>
  renderToStaticMarkup(createElement(OwnershipView, { ownership: { ...base, ...extra }, registrationStep, onChanged: () => undefined, onSuccess: () => undefined, onAlert: () => undefined, onStart: () => undefined }));
const tagOf = (html: string, pattern: RegExp) => (pattern.exec(html)?.[0] ?? '').replace(/ class="[^"]*"/g, '');

describe('謄本區塊', () => {
  it('還沒同意個資告知：顯示告知全文（換行保留）與兩顆原生送出鈕，表單整個停用', () => {
    const html = render({});
    expect(html).toContain('個資告知');
    expect(html).toContain('謄本個資告知');
    expect(html).toContain('whitespace-pre-line');
    expect(html).toMatch(/<button[^>]*value="agree"[^>]*>(?:<[^>]*>)*同意並繼續/);
    expect(html).toMatch(/<button[^>]*value="object"[^>]*>(?:<[^>]*>)*不同意/);
    expect(html).toContain('同意個資告知後，才能上傳謄本。');
    expect(html).toMatch(/<fieldset[^>]*disabled/);
    expect(html).toContain('上傳謄本');
  });

  it('已同意：沒有告知區塊，表單可用；欄位有標籤、name、autocomplete、必填，檔案欄只收規則層的類型並寫出上限', () => {
    const html = render({ consent: { ...base.consent, agreed: true } });
    expect(html).not.toContain('同意並繼續');
    expect(html).toContain('你已同意「謄本個資告知」。');
    expect(html).not.toMatch(/<fieldset[^>]*disabled/);
    const file = tagOf(html, /<input[^>]*id="transcript-file"[^>]*>/);
    expect(file).toContain('type="file"');
    expect(file).toContain('name="file"');
    expect(file).toContain(`accept="${TRANSCRIPT_ACCEPT}"`);
    expect(file).toContain('aria-describedby="transcript-file-hint"');
    expect(html).toContain(`上傳第二類謄本。${TRANSCRIPT_FILE_RULE_TEXT}。`);
    const owner = tagOf(html, /<input[^>]*id="transcript-claimedOwner"[^>]*>/);
    expect(owner).toContain('name="claimedOwner"');
    expect(owner).toContain('autoComplete="name"');
    expect(owner).toContain('aria-required="true"');
    const date = tagOf(html, /<input[^>]*id="transcript-acquiredAt"[^>]*>/);
    expect(date).toContain('type="date"');
    expect(date).toMatch(/max="\d{4}-\d{2}-\d{2}"/);
    for (const id of ['file', 'claimedOwner', 'acquiredAt']) expect(html).toMatch(new RegExp(`<label[^>]*for="transcript-${id}"`));
    expect(html).not.toContain('type="number"');
    expect(html).toContain('type="submit"');
    expect(html).toContain('送出謄本');
    // 信託的四項在勾選之前不顯示
    expect(html).not.toContain('謄本顯示信託登記時，必須補上下列四項資料。');
  });

  it('核對沒通過：寫出訊息與修正方法，用原主張的所有權人預填，按鈕改成重新送出', () => {
    const html = render({ consent: { ...base.consent, agreed: true }, node_status: 'failed', messages: ['建號不符'], submission, verification_status: 'failed' } as Partial<PropertyOwnership>, 'failed');
    expect(html).toContain('文件核對未通過');
    expect(html).toContain('建號不符');
    expect(html).toContain('請依訊息修正，再重新送出謄本。');
    expect(html).toContain('修正後重新送出');
    expect(html).toContain('重新送出謄本');
    expect(html).toContain('value="王小明"');
    expect(html).toContain('最新一次送件（第 2 次）');
    expect(html).toContain('a.pdf（2 KB）');
    expect(html).toContain('未通過');
  });

  it('核對中：說明會用站內通知告知，沒有表單', () => {
    const html = render({ node_status: 'pending_verification', messages: ['平台核對中。'], submission, can_submit: false } as Partial<PropertyOwnership>, 'under_review');
    expect(html).toContain('平台核對完成後，會用站內通知告訴你結果。');
    expect(html).not.toContain('<form');
    expect(html).toContain('平台核對中');
  });

  it('已核對：顯示核對結果', () => {
    const html = render({ node_status: 'verified', verification_status: 'verified', verified_note: '平台已比對出租權源文件', submission, checked_at: '2026-12-03T02:00:00.000Z', holder_masked: '王○明', can_submit: false } as Partial<PropertyOwnership>);
    expect(html).toContain('已核對');
    expect(html).toContain('平台已比對出租權源文件');
    expect(html).toContain('謄本登記名義人（已遮罩）');
    expect(html).toContain('王○明');
  });

  it('還沒有建號：說明原因，沒有表單', () => {
    const noKey = render({ has_key: false, can_submit: false });
    expect(noKey).toContain('這個物件還沒有建號。請先補建號，再上傳謄本。');
    expect(render({ has_key: false, can_submit: false }, 'awaiting_transcript')).toContain('這份登錄申請還沒有建號。請先補建號，再上傳謄本。');
    expect(noKey).not.toContain('<form');
  });
});

describe('信託登記的四項資料：長度提示和舊的物件頁區塊相同', () => {
  const empty = { registeredOwner: '', relatedParties: '', registrationStatus: '', leaseClause: '' };
  const html = renderToStaticMarkup(createElement(TrustFields, { trust: { ...empty, leaseClause: '甲乙丙' }, errors: {}, onChange: () => undefined, onBlur: () => undefined }));
  const field = (name: string) => tagOf(html, new RegExp(`<(?:input|textarea)[^>]*id="transcript-${name}"[^>]*>`));

  it('出租權限條款：保留 maxLength，並顯示字數計數', () => {
    expect(field('trustLeaseClause')).toContain(`maxLength="${TRUST_FIELD_MAX}"`);
    expect(html).toContain(`3 / ${TRUST_FIELD_MAX}`);
    expect(field('trustLeaseClause')).toContain('aria-describedby="transcript-trustLeaseClause-hint"');
  });

  it('其他三項：不設 maxLength，不顯示字數計數（超過上限時由檢查顯示「不得超過」並擋下送出）', () => {
    for (const name of ['trustRegisteredOwner', 'trustRelatedParties', 'trustRegistrationStatus']) {
      expect(field(name)).toContain('type="text"');
      expect(field(name)).not.toContain('maxLength');
    }
    expect(html.match(/ \/ 500/g)).toHaveLength(1);
  });

  it('超過上限的錯誤句子取自規則層，顯示在欄位旁邊', () => {
    const over = renderToStaticMarkup(createElement(TrustFields, { trust: empty, errors: { trustRegisteredOwner: `登記所有權人不得超過 ${TRUST_FIELD_MAX} 字` }, onChange: () => undefined, onBlur: () => undefined }));
    expect(over).toContain(`登記所有權人不得超過 ${TRUST_FIELD_MAX} 字`);
    expect(tagOf(over, /<input[^>]*id="transcript-trustRegisteredOwner"[^>]*>/)).toContain('aria-invalid="true"');
  });
});

describe('兩顆「不同意」分得出是哪一份告知', () => {
  it('謄本的個資告知：看得見的字是「不同意」，名稱後面寫出告知的標題；「同意並繼續」維持原名', () => {
    const html = render({});
    expect(html).toMatch(/<button[^>]*value="object"[^>]*aria-label="不同意（謄本個資告知）"[^>]*>(?:<[^>]*>)*不同意<\/button>/);
    expect(html).toMatch(/<button[^>]*value="agree"[^>]*>(?:<[^>]*>)*同意並繼續<\/button>/);
  });
});
