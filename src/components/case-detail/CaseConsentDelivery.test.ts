// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { consentDeliveryView } from '@/lib/case-detail/consent-delivery';
import type { CaseDetailConsentDelivery, CaseDetailView } from '@/lib/case-detail/view';
import type { ConsentDeliveryRecord, ConsentDeliveryStatus, ConsentRecipientStatus } from '@/lib/sublease-consent-delivery/reads';
import CaseConsentDelivery, { CONSENT_DELIVERY_TEXT, LinkDialogBody, linkDialogWords, ResendDialogBody, resendWords } from './CaseConsentDelivery';
import CaseDetailNext from './CaseDetailNext';
import { caseDetail } from './test-fixtures';

// 轉租案件概況的「轉租同意確認書的交付」區（#1051）：一人一列的狀態、每一列的操作、取得連結前的確認內容。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面；確認視窗在按下之前不出現，內容拆出來單獨檢查。
// 複製、再試一次不重複取得連結的行為在 src/lib/sign-link/copy-consent-link.test.ts；各狀態的文字與操作的判斷在 src/lib/case-detail/consent-delivery.test.ts。

// 改寫（#1394）：案件詳情畫官方外框，外框讀目前的網址（側欄反白），所以多 mock usePathname
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }), usePathname: () => '/cases/C1', useSearchParams: () => new URLSearchParams() }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const delivery = (over: Partial<ConsentDeliveryRecord> = {}): ConsentDeliveryRecord => ({
  id: 'D1', origin: 'contract_sent', result: 'sent', createdAt: '2026-12-22T02:00:00.000Z', sentAt: '2026-12-22T02:01:00.000Z', failureReason: null,
  recipientEmail: 'li@example.com', linkExpiresAt: '2026-12-29T02:00:00.000Z', firstDownloadedAt: null, ...over,
});
const recipient = (over: Partial<ConsentRecipientStatus> = {}): ConsentRecipientStatus => ({
  partyId: 'P1', relation: 'lessee', name: '李小姐', email: 'li@example.com', state: 'sent', mailBlock: null, linkExpiresAt: '2026-12-29T02:00:00.000Z', firstDownloadedAt: null, deliveries: [delivery()], ...over,
});
const status = (over: Partial<ConsentDeliveryStatus> = {}): ConsentDeliveryStatus => ({ applicable: true, linkAvailable: true, recipients: [recipient()], formerDeliveries: [], ...over });
const viewOf = (s: ConsentDeliveryStatus, can: { send?: boolean; correctEmail?: boolean; caseState?: 'signing' | 'active' | 'draft' | 'aborted' } = {}): CaseDetailConsentDelivery =>
  consentDeliveryView(s, { send: true, correctEmail: true, caseState: 'signing', ...can })!;
const render = (view: CaseDetailConsentDelivery) => renderToStaticMarkup(createElement(CaseConsentDelivery, { caseId: 'C1', view }));
// 按鈕的可見文字短（姓名在同一列的標題），用 aria-label 帶是哪一位；可見文字包含在名稱裡（WCAG 2.5.3）
const button = (html: string, ariaLabel: string) => html.match(new RegExp(`<button[^>]*aria-label="${ariaLabel}"[^>]*>[^<]*</button>`))?.[0] ?? '';
const LINK_LABEL = (name: string) => `取得下載連結：${name}的轉租同意確認書`;

const MAIL_OFF = recipient({ state: 'not_delivered', mailBlock: 'mail_off', linkExpiresAt: null, deliveries: [delivery({ result: 'not_sent', sentAt: null })] });
const FAILED = recipient({ partyId: 'P2', relation: 'co_lessee', name: '陳先生', email: 'chen@example.com', state: 'failed', deliveries: [delivery({ result: 'failed', sentAt: null, failureReason: '收件信箱無法投遞', recipientEmail: 'chen@example.com' })], linkExpiresAt: null });

describe('每位承租人一列', () => {
  it('標題、人數，承租人與共同承租人各一列，寫出姓名、關係與各自的狀態', () => {
    const html = render(viewOf(status({ recipients: [MAIL_OFF, FAILED] })));
    const t = text(html);
    expect(t).toContain(CONSENT_DELIVERY_TEXT.title);
    expect(t).toContain('|2|');
    for (const s of ['李小姐', '承租人', '沒有寄出', '陳先生', '共同承租人', '寄送失敗', '收件信箱無法投遞']) expect(t, s).toContain(s);
    expect(html.match(/<li /g)).toHaveLength(2);
  });

  it('狀態用文字寫出，不只靠顏色', () => {
    const html = render(viewOf(status({ recipients: [recipient()] })));
    expect(text(html)).toContain('已寄出');
  });

  it('已寄出而且對方已下載：寫已下載與日期', () => {
    const t = text(render(viewOf(status({ recipients: [recipient({ firstDownloadedAt: '2026-12-23T03:00:00.000Z' })] }))));
    expect(t).toContain('已下載');
    expect(t).toContain('2026-12-23');
  });

  it('不寫成已送達，也不寫成必須先交付才能簽', () => {
    const t = text(render(viewOf(status({ recipients: [recipient(), MAIL_OFF, FAILED] }))));
    expect(t).not.toMatch(/已送達|必須|才能簽|才可簽/);
  });
});

describe('每一列的操作', () => {
  it('能重寄、能取得連結：兩個按鈕都在，按鈕寫出是哪一位，都不是主要按鈕', () => {
    const html = render(viewOf(status({ recipients: [recipient()] })));
    expect(button(html, '重寄給李小姐')).toContain('>重寄<');
    expect(button(html, LINK_LABEL('李小姐'))).toContain('>取得下載連結<');
    expect(html).not.toMatch(/data-variant="default"/);
  });

  it('兩位收件人：按鈕各自指向自己，不影響別人', () => {
    const html = render(viewOf(status({ recipients: [MAIL_OFF, FAILED] })));
    expect(button(html, LINK_LABEL('李小姐'))).not.toBe('');
    expect(button(html, LINK_LABEL('陳先生'))).not.toBe('');
    expect(button(html, '重寄給陳先生')).not.toBe('');
    // 李小姐平台不寄信：沒有重寄
    expect(button(html, '重寄給李小姐')).toBe('');
  });

  it('沒有電子檔：沒有取得連結，也沒有重寄，寫明交付紙本', () => {
    const html = render(viewOf(status({ linkAvailable: false, recipients: [recipient({ state: 'not_delivered', mailBlock: 'no_file', deliveries: [], linkExpiresAt: null })] })));
    expect(html).not.toContain('<button');
    expect(text(html)).toContain('紙本');
  });

  it('沒有權限：看得到狀態與原因，沒有任何按鈕', () => {
    const html = render(viewOf(status({ recipients: [MAIL_OFF, FAILED] }), { send: false }));
    expect(html).not.toContain('<button');
    expect(text(html)).toContain('收件信箱無法投遞');
  });

  it('寄送中：不能重寄，仍能取得連結', () => {
    const html = render(viewOf(status({ recipients: [recipient({ state: 'sending', deliveries: [delivery({ result: 'sending', sentAt: null })] })] })));
    expect(button(html, '重寄給李小姐')).toBe('');
    expect(button(html, LINK_LABEL('李小姐'))).not.toBe('');
  });

  it('確認視窗在按下之前不出現（取得連結與重寄都先確認）', () => {
    expect(render(viewOf(status()))).not.toContain('role="alertdialog"');
  });
});

describe('畫面不顯示網址', () => {
  it('任何狀態的標記裡都沒有連結的路徑與網址', () => {
    const html = render(viewOf(status({ recipients: [recipient(), MAIL_OFF, FAILED, recipient({ partyId: 'P3', name: '張三', state: 'link_issued', deliveries: [delivery({ origin: 'link', result: 'link_issued', sentAt: null })] })] })));
    expect(html).not.toMatch(/sublease-consent|https?:\/\//);
  });
});

describe('取得連結前的確認內容', () => {
  const body = (props: Partial<Parameters<typeof LinkDialogBody>[0]> = {}) => text(renderToStaticMarkup(createElement(LinkDialogBody, { error: null, blocked: false, queued: false, ...props })));

  it('標題與說明：寫出是哪一位的轉租同意確認書連結；說明提示先前的連結立刻失效，只影響這一位', () => {
    const w = linkDialogWords('李小姐', null);
    expect(w.title).toBe('取得李小姐的轉租同意確認書連結？');
    expect(w.description).toContain('先前交給李小姐的連結會立刻失效');
    expect(w.description).toContain('包括已寄出的信裡的連結');
    expect(w.description).toContain('以及你自己轉交的');
    expect(w.description).toContain('其他人的連結不受影響');
  });

  it('本文寫明連結用複製的方式交給業者、不顯示網址，之後不能再取得，要用時得重新取得；說明只在標題的說明裡讀一次', () => {
    const t = body();
    expect(t).toContain('複製到剪貼簿');
    expect(t).toContain('畫面不顯示網址');
    expect(t).toContain('之後不能再取得');
    expect(t).toContain('重新取得');
    expect(t).not.toContain('先前交給');
  });

  it('寄送中：寫明排隊中的信不會再寄', () => {
    expect(body({ queued: true })).toContain('排隊中的信不會再寄');
    expect(body({ queued: false })).not.toContain('排隊中的信');
  });

  it('取得失敗或結果不明：用 alert 角色寫出原因', () => {
    const html = renderToStaticMarkup(createElement(LinkDialogBody, { error: '無法確認有沒有取得連結。先前的連結可能已失效，請再取得一次。', blocked: false, queued: false }));
    expect(html).toMatch(/role="alert"[^>]*>無法確認/);
  });

  it('複製被擋下：標題換成無法複製，說明是原因與下一步；本文說明連結已取得、先前的連結已失效、關閉後取不回來', () => {
    const w = linkDialogWords('李小姐', { title: '無法複製李小姐的轉租同意確認書連結', message: '瀏覽器不允許寫入剪貼簿。請允許這個網站使用剪貼簿，再按「再試一次」。' });
    expect(w.title).toBe('無法複製李小姐的轉租同意確認書連結');
    expect(w.description).toContain('再按「再試一次」');
    const t = body({ blocked: true });
    expect(t).toContain('先前的連結已失效');
    expect(t).toContain('重新取得');
    expect(t).not.toContain('複製到剪貼簿，畫面不顯示網址');
  });

  it('任何狀態的畫面都沒有網址', () => {
    const html = renderToStaticMarkup(createElement(LinkDialogBody, { error: null, blocked: true, queued: true }));
    expect(html).not.toMatch(/sublease-consent|https?:\/\//);
  });
});

describe('重寄前的確認內容', () => {
  it('說明寫明先前交給這位的連結（包括自己轉交的）會失效，信寄出後收不回，與 24 小時 3 次的限制', () => {
    const w = resendWords('李小姐');
    expect(w.title).toBe('重寄給李小姐？');
    expect(w.description).toContain('先前交給李小姐的連結');
    expect(w.description).toContain('包括你自己轉交的');
    expect(w.description).toContain('寄出後收不回');
    expect(w.description).toContain('24 小時內最多重寄 3 次');
  });

  it('本文寫出收件的 email，長地址能換行；失敗時寫原因', () => {
    const html = renderToStaticMarkup(createElement(ResendDialogBody, { name: '李小姐', email: 'a-very-long-address-for-the-tenant@example-company-name.example.com', error: '同一位收件人 24 小時內最多重寄 3 次' }));
    expect(html).toMatch(/class="[^"]*break-all[^"]*"[^>]*>a-very-long-address/);
    expect(html).toMatch(/role="alert"[^>]*>同一位收件人/);
  });
});

describe('先前的交付與不適用', () => {
  it('更正 Email 前、被撤回的合約的交付：寫連結已失效，不當成現在收件人的狀態', () => {
    const html = render(viewOf(status({ formerDeliveries: [delivery({ id: 'D0', recipientEmail: 'old@example.com' })] })));
    expect(text(html)).toContain('連結都已失效');
    expect(html).not.toContain('old@example.com');
  });

  it('被拒簽或撤回：只寫連結已失效與重新送簽，沒有收件人列與按鈕', () => {
    const html = render(viewOf(status({ applicable: false, linkAvailable: false, recipients: [], formerDeliveries: [delivery()] }), { caseState: 'draft' }));
    expect(text(html)).toContain('已失效');
    expect(text(html)).toContain('重新送簽');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<li');
  });

  it('案件放棄：寫案件已放棄、連結已失效，沒有按鈕', () => {
    const html = render(viewOf(status({ applicable: false, linkAvailable: false, recipients: [], formerDeliveries: [delivery()] }), { caseState: 'aborted' }));
    expect(text(html)).toContain('案件已放棄');
    expect(html).not.toContain('<button');
  });

  it('簽署中還沒交付：提醒在對方簽名前交付', () => {
    expect(text(render(viewOf(status({ recipients: [MAIL_OFF] }))))).toContain('請在對方簽名前交付');
  });
});

describe('案件詳情的概況', () => {
  const base = (over: Partial<CaseDetailView> = {}): CaseDetailView => ({ ...caseDetail('sublease', 'signing'), mainAction: undefined, ...over });
  const page = (over: Partial<CaseDetailView>) => renderToStaticMarkup(createElement(CaseDetailNext, { detail: base(over) }));
  const view = viewOf(status({ recipients: [MAIL_OFF] }));

  it('主辦組織的轉租案件概況放這一區', () => {
    expect(page({ consentDelivery: view })).toContain(`aria-label="${CONSENT_DELIVERY_TEXT.title}"`);
  });

  it('別的組織的案件成員看不到，即使資料裡帶了', () => {
    expect(page({ scope: 'member', consentDelivery: view })).not.toContain(`aria-label="${CONSENT_DELIVERY_TEXT.title}"`);
  });

  it('資料沒有這一區（不是轉租案件、沒有權限、還沒送簽）：不畫', () => {
    expect(page({})).not.toContain(`aria-label="${CONSENT_DELIVERY_TEXT.title}"`);
    expect(page({ ...caseDetail('lease', 'signing') })).not.toContain(CONSENT_DELIVERY_TEXT.title);
  });

  it('放在通知出租人之前：送簽時先交給承租人，簽完才通知出租人', () => {
    const html = page({
      consentDelivery: view,
      lessorNotice: { kind: 'not_sent', overdue: false, completedOn: '2026-12-01', dueOn: '2026-12-31', failureReason: null, latestFailed: false, lastSentOn: null, recipient: 'owner@example.com', canResend: true, canRecord: true, record: null, history: [] },
    });
    expect(html.indexOf(CONSENT_DELIVERY_TEXT.title)).toBeGreaterThan(-1);
    expect(html.indexOf(CONSENT_DELIVERY_TEXT.title)).toBeLessThan(html.indexOf('aria-label="通知出租人"'));
  });
});
