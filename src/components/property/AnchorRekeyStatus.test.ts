// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import { KEYED_ANCHOR, registration } from '@/components/registration/registration-fixtures';
import { REKEY_NEEDS_TRANSCRIPT_MESSAGE, REKEY_REJECT_DEFAULT_REASON } from '@/lib/ownership/messages';
import { REKEY_APPLICANT_TEXT } from '@/lib/ownership/rekey-display';
import type { AnchorRekeyKey, Property, PropertyAnchorRekey, PropertyOwnership } from '@/lib/types';
import AnchorPanel from './AnchorPanel';
import AnchorRekeyStatus from './AnchorRekeyStatus';
import { rekeyApplicantView } from '@/lib/ownership/rekey-display';

// 物件頁建號區塊的修正建號狀態（MIL-219 畫面段）：審核中（未補傳與已補傳）、已核准、已駁回，以及審核中不能再送第二筆修正。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。上傳與同意的呼叫在 lib/ownership/rekey-flow.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties/P1',
}));

const CLAIMED: AnchorRekeyKey = { city_code: 'A', town_code: '02', section_code: '0021', building_no: '04567', sub_no: '000' };

const state = (over: Partial<PropertyAnchorRekey>): PropertyAnchorRekey => ({
  status: 'none',
  claimed_key: null,
  has_transcript: false,
  transcript_file_name: null,
  reject_reason: null,
  decided_at: null,
  message: null,
  ...over,
});

const consent = (agreed: boolean): PropertyOwnership['consent'] => ({ notice_type: 'transcript', version: 1, title: '謄本與身分證件的個資告知', text: '個資告知全文', agreed });

const pendingNoTranscript = state({ status: 'pending', claimed_key: CLAIMED, message: REKEY_NEEDS_TRANSCRIPT_MESSAGE });
const pendingWithTranscript = state({ status: 'pending', claimed_key: CLAIMED, has_transcript: true, transcript_file_name: '新謄本.pdf' });
const approved = state({ status: 'approved', claimed_key: CLAIMED, decided_at: '2026-11-30T03:00:00.000Z' });
const rejected = state({ status: 'rejected', claimed_key: CLAIMED, reject_reason: '請確認謄本與建號', decided_at: '2026-11-30T03:00:00.000Z' });

function status(rekey: PropertyAnchorRekey | null, agreed = true, withConsent = true): string {
  return renderToStaticMarkup(
    createElement(
      AntApp,
      null,
      createElement(AnchorRekeyStatus, {
        propertyId: 'P1',
        view: rekeyApplicantView(rekey),
        claimed: rekey?.claimed_key ?? null,
        current: { city_code: KEYED_ANCHOR.city_code, town_code: KEYED_ANCHOR.town_code, section_code: KEYED_ANCHOR.section_code },
        consent: withConsent ? consent(agreed) : null,
        onChanged: () => undefined,
      }),
    ),
  );
}

describe('AnchorRekeyStatus：沒送過修正', () => {
  it('什麼都不畫', () => {
    for (const out of [status(null), status(state({ status: 'none' }))]) {
      expect(out).not.toContain('ant-alert');
      expect(out).not.toContain('type="file"');
    }
  });
});

describe('AnchorRekeyStatus：審核中，還沒補傳新謄本', () => {
  const out = status(pendingNoTranscript);

  it('顯示修正審核中與申請的新建號', () => {
    expect(out).toContain(REKEY_APPLICANT_TEXT.pendingTitle);
    expect(out).toContain('申請的新建號：建號 04567-000');
    expect(out).toContain(REKEY_APPLICANT_TEXT.pendingNoSecond);
  });

  it('提示補傳，並提供上傳（檔案限制沿用既有的說明）', () => {
    expect(out).toContain(REKEY_NEEDS_TRANSCRIPT_MESSAGE);
    expect(out).toContain('type="file"');
    expect(out).toContain('accept=".pdf,.png,.jpg,.jpeg"');
    expect(out).toContain('格式是 PDF、PNG 或 JPG，一次一個檔案，不超過 10 MB');
    expect(out).toContain('type="submit"');
    expect(out.replace(/\s+/g, '')).toContain('<span>補傳新謄本</span>');
  });

  it('已同意個資告知：不再顯示告知全文，上傳沒有停用', () => {
    expect(out).toContain(REKEY_APPLICANT_TEXT.consentAgreed);
    expect(out).not.toContain('個資告知全文');
    expect(out).not.toContain(REKEY_APPLICANT_TEXT.consentNeeded);
  });
});

describe('AnchorRekeyStatus：還沒同意個資告知', () => {
  const out = status(pendingNoTranscript, false);

  it('顯示告知全文與同意、不同意，上傳停用', () => {
    expect(out).toContain('個資告知全文');
    expect(out.replace(/\s+/g, '')).toContain('<span>同意並繼續</span>');
    expect(out.replace(/\s+/g, '')).toContain('<span>不同意</span>');
    expect(out).toContain(REKEY_APPLICANT_TEXT.consentNeeded);
    expect(out.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? '').toContain('disabled');
  });
});

describe('AnchorRekeyStatus：審核中，已補傳新謄本', () => {
  const out = status(pendingWithTranscript);

  it('顯示檔名與等待結果的說明，提示補傳的文字消失', () => {
    expect(out).toContain(REKEY_APPLICANT_TEXT.pendingTitle);
    expect(out).toContain('新謄本.pdf');
    expect(out).toContain(REKEY_APPLICANT_TEXT.pendingWithTranscript);
    expect(out).not.toContain(REKEY_NEEDS_TRANSCRIPT_MESSAGE);
  });

  it('能換成新的檔案', () => {
    expect(out).toContain(REKEY_APPLICANT_TEXT.transcriptReplace);
    expect(out.replace(/\s+/g, '')).toContain('<span>換新謄本</span>');
  });
});

describe('AnchorRekeyStatus：已核准', () => {
  it('顯示已核准與決定時間', () => {
    const out = status(approved);
    expect(out).toContain(REKEY_APPLICANT_TEXT.approvedTitle);
    expect(out).toContain('物件的建號已更新');
    expect(out).toContain('2026');
    expect(out).not.toContain('type="file"');
  });
});

describe('AnchorRekeyStatus：已駁回', () => {
  it('顯示營運者寫的原因原文，並說明能再送一次', () => {
    const out = status(rejected);
    expect(out).toContain(REKEY_APPLICANT_TEXT.rejectedTitle);
    expect(out).toContain('請確認謄本與建號');
    expect(out).toContain(REKEY_APPLICANT_TEXT.rejectedRetry);
    expect(out).not.toContain('type="file"');
  });

  it('原因是預設文字時照樣顯示，申請人看不出別的差異', () => {
    expect(status(state({ status: 'rejected', claimed_key: CLAIMED, reject_reason: REKEY_REJECT_DEFAULT_REASON }))).toContain(REKEY_REJECT_DEFAULT_REASON);
  });

  it('不顯示新建號有沒有人持有的任何字眼', () => {
    const out = status(rejected);
    expect(out).not.toContain('已有人');
    expect(out).not.toContain('其他組織');
    expect(out).not.toContain('衝突');
  });
});

describe('AnchorPanel：修正建號的入口', () => {
  const base = registration('P1', 'under_review');
  const { step: _step, ...rest } = base;
  void _step;
  const property: Property = {
    ...rest,
    stage: 'property',
    anchor: KEYED_ANCHOR,
    verification_status: 'verified',
    unit: { suffix: '0000', label: null, floor: null, unit_type: 'whole', status: 'active', display_code: 'F18-P1' },
  };

  const panel = (rekey: PropertyAnchorRekey | null, over: { readOnly?: boolean } = {}) =>
    renderToStaticMarkup(
      createElement(AntApp, null, createElement(AnchorPanel, { property, onChanged: () => undefined, rekey, consent: consent(true), ...over })),
    );
  const hasEditButton = (out: string) => out.replace(/\s+/g, '').includes('<span>修正建號</span>');

  it('沒送過修正：有修正建號的按鈕', () => {
    expect(hasEditButton(panel(null))).toBe(true);
    expect(hasEditButton(panel(state({ status: 'none' })))).toBe(true);
  });

  it('審核中（未補傳與已補傳）：沒有修正建號的按鈕，說明不能再送', () => {
    for (const rekey of [pendingNoTranscript, pendingWithTranscript]) {
      const out = panel(rekey);
      expect(hasEditButton(out)).toBe(false);
      expect(out).toContain(REKEY_APPLICANT_TEXT.pendingNoSecond);
      expect(out).toContain(REKEY_APPLICANT_TEXT.pendingTitle);
    }
  });

  it('已核准：顯示新的建號，仍能再修正', () => {
    const out = panel(approved);
    expect(out).toContain(REKEY_APPLICANT_TEXT.approvedTitle);
    expect(out).toContain('01234-000');
    expect(hasEditButton(out)).toBe(true);
  });

  it('已駁回：顯示原因，能再送一次', () => {
    const out = panel(rejected);
    expect(out).toContain('請確認謄本與建號');
    expect(hasEditButton(out)).toBe(true);
  });

  it('所有權已變更的物件唯讀：不顯示修正建號的狀態與按鈕', () => {
    const out = panel(pendingNoTranscript, { readOnly: true });
    expect(out).not.toContain(REKEY_APPLICANT_TEXT.pendingTitle);
    expect(hasEditButton(out)).toBe(false);
  });

  it('登錄申請：修正不用審核，不顯示修正建號的狀態', () => {
    const out = renderToStaticMarkup(
      createElement(AntApp, null, createElement(AnchorPanel, { property: registration('R1', 'awaiting_transcript'), onChanged: () => undefined, rekey: pendingNoTranscript, consent: consent(true) })),
    );
    expect(out).not.toContain(REKEY_APPLICANT_TEXT.pendingTitle);
    expect(hasEditButton(out)).toBe(true);
  });
});
