// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CONSENT_CLOSING,
  consentNoticeOfEvaluation,
  consentNoticeSignerNotOnRoster,
  CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_CODE,
} from '@/lib/ownership/consent-notice';
import { CONSENT_STATUTE, evaluateConsent } from '@/lib/ownership/consent-threshold';
import { consentRows, type CaseShare } from '@/lib/ownership/consent-threshold-cases';
import CoOwnerConsentNotice, { CO_OWNER_CONSENT_NOTICE_ID } from './CoOwnerConsentNotice';

// 共有人同意門檻的說明元件（MIL-226 畫面段）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查文字與結構。

function render(shares: CaseShare[]): string {
  const evaluation = evaluateConsent({ rows: consentRows(shares), signerRowNo: 1, coveredRowNos: [] });
  return renderToStaticMarkup(createElement(CoOwnerConsentNotice, { notice: consentNoticeOfEvaluation(evaluation) }));
}

describe('CoOwnerConsentNotice：未達門檻', () => {
  it('唯一的最小集合：寫依據、差距、需要誰同意與上傳同意書', () => {
    const html = render([[1, 2], [1, 2]]);
    expect(html).toContain(CONSENT_STATUTE);
    expect(html).toContain('人數過半至少要 2 位，還差 1 位。');
    expect(html).toContain('依最新核對的謄本，需要你與共有人○2同意。');
    expect(html).toContain(CONSENT_CLOSING);
  });

  it('多種組合：列出候選的遮罩姓名與應有部分', () => {
    const html = render([[1, 3], [1, 3], [1, 3]]);
    expect(html).toContain('下列共有人當中再有 1 位同意：');
    expect(html).toContain('共有人○2（1/3）');
    expect(html).toContain('共有人○3（1/3）');
    expect(html).not.toContain('依最新核對的謄本，需要你與');
  });

  it('外層有固定的 id，送簽按鈕的 aria-describedby 指向它', () => {
    expect(render([[1, 2], [1, 2]])).toContain(`id="${CO_OWNER_CONSENT_NOTICE_ID}"`);
  });

  it('不提供聯絡方式：沒有輸入框、按鈕與連結', () => {
    const html = render([[1, 3], [1, 3], [1, 3]]);
    expect(html).not.toMatch(/<input|<textarea|<button|<a /);
    expect(html).not.toMatch(/email|Email|電話|通知對方|邀請/);
  });

  it('不寫契約無效，不提其他共有人有沒有使用平台', () => {
    const html = render([[1, 2], [1, 2]]);
    expect(html).not.toMatch(/無效|租約|平台|加入/);
  });

  it('不寫 inline style', () => {
    expect(render([[1, 2], [1, 2]])).not.toContain('style=');
  });
});

describe('CoOwnerConsentNotice：簽約人不在所有權部', () => {
  it('只顯示固定句子，不寫差距，也不叫使用者上傳同意書', () => {
    const html = renderToStaticMarkup(createElement(CoOwnerConsentNotice, { notice: consentNoticeSignerNotOnRoster() }));
    expect(html).toContain('最新核對的所有權部沒有你的資料，無法送簽。請確認物件的所有權登記是否已變更。');
    expect(html).toContain(`data-consent-code="${CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_CODE}"`);
    expect(html).not.toContain(CONSENT_CLOSING);
    expect(html).not.toContain(CONSENT_STATUTE);
  });
});

describe('CoOwnerConsentNotice：前往上傳同意書的連結（MIL-227 畫面段乙）', () => {
  const evaluation = evaluateConsent({ rows: consentRows([[1, 2], [1, 2]]), signerRowNo: 1, coveredRowNos: [] });
  const withLink = renderToStaticMarkup(createElement(CoOwnerConsentNotice, { notice: consentNoticeOfEvaluation(evaluation), uploadHref: '/contracts/K1#co-owner-consent' }));

  it('傳 uploadHref 時，最後一句之後有連結，指到合約詳情的面板', () => {
    expect(withLink).toContain('<a href="/contracts/K1#co-owner-consent">前往上傳同意書</a>');
  });

  it('不傳 uploadHref（建約精靈）維持純文字，沒有連結', () => {
    expect(render([[1, 2], [1, 2]])).not.toContain('前往上傳同意書');
  });

  it('簽約人不在所有權部時沒有最後一句，也沒有連結', () => {
    const html = renderToStaticMarkup(createElement(CoOwnerConsentNotice, { notice: consentNoticeSignerNotOnRoster(), uploadHref: '/contracts/K1#co-owner-consent' }));
    expect(html).not.toContain('前往上傳同意書');
  });
});
