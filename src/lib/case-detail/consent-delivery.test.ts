import { describe, expect, it } from 'vitest';
import type { CaseState } from '@/lib/case-model';
import type { ConsentDeliveryRecord, ConsentDeliveryStatus, ConsentRecipientStatus } from '@/lib/sublease-consent-delivery/reads';
import { consentDeliveryView, correctEmailConsentNote, CONSENT_DELIVERY_WORDS } from './consent-delivery';

// 轉租案件的「轉租同意確認書的交付」區（#1051）：把 #1053 的交付狀態換成每一位承租人一列的文字與可用的操作。
// 純函式，沒有 I/O。後端分得出的七種狀態、四種不能寄信的原因都各有文字；沒交到時寫出業者下一步能做什麼。

const delivery = (over: Partial<ConsentDeliveryRecord> = {}): ConsentDeliveryRecord => ({
  id: 'D1', origin: 'contract_sent', result: 'sent', createdAt: '2026-12-22T02:00:00.000Z', sentAt: '2026-12-22T02:01:00.000Z', failureReason: null,
  recipientEmail: 'li@example.com', linkExpiresAt: '2026-12-29T02:00:00.000Z', firstDownloadedAt: null, ...over,
});

const recipient = (over: Partial<ConsentRecipientStatus> = {}): ConsentRecipientStatus => ({
  partyId: 'P1', relation: 'lessee', name: '李小姐', email: 'li@example.com', state: 'sent', mailBlock: null,
  linkExpiresAt: '2026-12-29T02:00:00.000Z', firstDownloadedAt: null, deliveries: [delivery()], ...over,
});

const status = (over: Partial<ConsentDeliveryStatus> = {}): ConsentDeliveryStatus => ({ applicable: true, linkAvailable: true, recipients: [recipient()], formerDeliveries: [], ...over });
const CAN: { send: boolean; correctEmail: boolean; caseState: CaseState } = { send: true, correctEmail: true, caseState: 'signing' };
const viewOf = (s: ConsentDeliveryStatus, can: Partial<typeof CAN> = {}) => consentDeliveryView(s, { ...CAN, ...can })!;
const rowOf = (over: Partial<ConsentRecipientStatus>, can: Partial<typeof CAN> = {}, extra: Partial<ConsentDeliveryStatus> = {}) => viewOf(status({ recipients: [recipient(over)], ...extra }), can).recipients[0];

describe('什麼時候有這一區', () => {
  it('還沒送簽，也沒有先前的交付：不畫這一區', () => {
    expect(consentDeliveryView(status({ applicable: false, linkAvailable: false, recipients: [] }), CAN)).toBeNull();
  });

  it('送簽後：每位收件人一列，承租人在前、共同承租人在後，寫出姓名與關係', () => {
    const v = viewOf(status({ recipients: [recipient(), recipient({ partyId: 'P2', relation: 'co_lessee', name: '陳先生' })] }));
    expect(v.applicable).toBe(true);
    expect(v.recipients.map((r) => [r.name, r.relationLabel])).toEqual([
      ['李小姐', '承租人'],
      ['陳先生', '共同承租人'],
    ]);
  });

  it('被拒簽或撤回：寫出連結已失效，不給任何操作；重新送簽後再顯示新的交付', () => {
    const v = viewOf(status({ applicable: false, linkAvailable: false, recipients: [], formerDeliveries: [delivery()] }), { caseState: 'draft' });
    expect(v.applicable).toBe(false);
    expect(v.recipients).toEqual([]);
    expect(v.note).toBe(CONSENT_DELIVERY_WORDS.withdrawn);
    expect(v.note).toContain('已失效');
    expect(v.note).toContain('重新送簽');
  });

  it('先前的交付都沒有真的寄出或取得過連結：不寫連結已失效，也不畫這一區', () => {
    const none = status({ applicable: false, linkAvailable: false, recipients: [], formerDeliveries: [delivery({ result: 'not_sent', sentAt: null }), delivery({ id: 'D2', result: 'cancelled', sentAt: null })] });
    expect(consentDeliveryView(none, { ...CAN, caseState: 'draft' })).toBeNull();
    const v = viewOf(status({ formerDeliveries: [delivery({ result: 'not_sent', sentAt: null })] }));
    expect(v.formerNote).toBeNull();
  });

  it('案件放棄後：寫出案件已放棄與連結已失效', () => {
    const v = viewOf(status({ applicable: false, linkAvailable: false, recipients: [], formerDeliveries: [delivery()] }), { caseState: 'aborted' });
    expect(v.note).toBe(CONSENT_DELIVERY_WORDS.aborted);
    expect(v.note).toContain('已放棄');
    expect(v.note).toContain('已失效');
  });

  it('更正 Email 前的交付算作先前的交付，連結已失效；新收件人的狀態只看他自己的交付', () => {
    const v = viewOf(status({ recipients: [recipient({ state: 'sending', deliveries: [delivery({ result: 'sending', sentAt: null, recipientEmail: 'new@example.com' })] })], formerDeliveries: [delivery({ id: 'D0', recipientEmail: 'old@example.com' })] }));
    expect(v.recipients[0].statusLabel).toBe('寄送中');
    expect(v.recipients[0].help).not.toContain('old@example.com');
    expect(v.recipients[0].hadLink).toBe(false);
    expect(v.formerNote).toContain('已失效');
    expect(v.formerNote).toContain('1 筆');
  });
});

describe('每一種狀態的文字', () => {
  it('寄送中：同一列已有 Email，說明不重複寫；不給重寄；有電子檔時仍能取得連結', () => {
    const r = rowOf({ state: 'sending', deliveries: [delivery({ result: 'sending', sentAt: null })] });
    expect(r.statusLabel).toBe('寄送中');
    expect(r.help).not.toContain('li@example.com');
    expect(r.canResend).toBe(false);
    expect(r.canIssueLink).toBe(true);
  });

  it('已寄出、連結有效、還沒下載：寫出寄出日期與連結期限', () => {
    const r = rowOf({});
    expect(r.statusLabel).toBe('已寄出');
    expect(r.tone).toBe('done');
    expect(r.help).toContain('2026-12-22');
    expect(r.help).not.toContain('li@example.com');
    expect(r.help).toContain('2026-12-29');
    expect(r.help).toContain('還沒下載');
    expect(r.hadLink).toBe(true);
    expect(r.canResend).toBe(true);
    expect(r.canIssueLink).toBe(true);
  });

  it('已寄出但連結已失效、對方還沒下載：寫出下一步', () => {
    const r = rowOf({ linkExpiresAt: null });
    expect(r.statusLabel).toBe('已寄出');
    expect(r.tone).toBe('current');
    expect(r.help).toContain('連結已失效');
    expect(r.help).toContain('重寄');
    expect(r.help).toContain('取得連結');
  });

  it('已下載：寫出下載日期，優先於寄出的狀態', () => {
    const r = rowOf({ firstDownloadedAt: '2026-12-23T03:00:00.000Z' });
    expect(r.statusLabel).toBe('已下載');
    expect(r.tone).toBe('done');
    expect(r.help).toBe('這份文件已於 2026-12-23 下載。');
  });

  it('寄送失敗：寫出整理過的原因與下一步；先前寄出的連結還有效時一併寫出', () => {
    const r = rowOf({ state: 'failed', deliveries: [delivery({ result: 'failed', sentAt: null, failureReason: '收件信箱無法投遞' }), delivery({ id: 'D0' })] });
    expect(r.statusLabel).toBe('寄送失敗');
    expect(r.tone).toBe('error');
    expect(r.help).toContain('收件信箱無法投遞');
    expect(r.help).toContain('重寄');
    expect(r.help).toContain('取得連結');
    expect(r.help).toContain('先前寄出的連結有效到 2026-12-29');
  });

  it('寄送失敗而且沒有有效的連結：不寫先前的連結', () => {
    const r = rowOf({ state: 'failed', linkExpiresAt: null, deliveries: [delivery({ result: 'failed', sentAt: null, failureReason: null })] });
    expect(r.help).not.toContain('先前寄出的連結');
  });

  it('已取得連結：寫出取得日期與期限，不寫成已寄出；不給重寄時仍能再取得', () => {
    const r = rowOf({ state: 'link_issued', deliveries: [delivery({ origin: 'link', result: 'link_issued', sentAt: null })] });
    expect(r.statusLabel).toBe('已取得連結');
    expect(r.help).toContain('2026-12-22');
    expect(r.help).toContain('2026-12-29');
    expect(r.canIssueLink).toBe(true);
    expect(r.help).toContain('系統無法再顯示這個連結');
    expect(r.help).toContain('還沒轉交時請重新取得');
    expect(r.hadLink).toBe(true);
  });

  it('已取得連結：沒有取得連結的權限時，不寫要按什麼', () => {
    const r = rowOf({ state: 'link_issued', deliveries: [delivery({ origin: 'link', result: 'link_issued', sentAt: null })] }, { send: false });
    expect(r.help).toContain('系統無法再顯示這個連結');
    expect(r.help).not.toContain('重新取得');
  });

  it('已取得連結但連結已失效、對方還沒下載：寫出重新取得', () => {
    const r = rowOf({ state: 'link_issued', linkExpiresAt: null, deliveries: [delivery({ origin: 'link', result: 'link_issued', sentAt: null })] });
    expect(r.help).toContain('連結已失效');
    expect(r.help).toContain('重新取得');
  });

  it('沒有寄出：沒有 Email，寫明改取得連結，或更正 Email', () => {
    const r = rowOf({ state: 'not_delivered', mailBlock: 'no_email', email: null, deliveries: [delivery({ result: 'not_sent', sentAt: null, recipientEmail: null })] });
    expect(r.statusLabel).toBe('沒有寄出');
    expect(r.help).toContain('沒有可寄的 email');
    expect(r.help).toContain('取得連結');
    expect(r.help).toContain('更正 email');
    expect(r.canResend).toBe(false);
    expect(r.canIssueLink).toBe(true);
  });

  it('沒有寄出：沒有 Email，但不能更正（沒有權限）時不提更正', () => {
    const r = rowOf({ state: 'not_delivered', mailBlock: 'no_email', email: null, deliveries: [] }, { correctEmail: false });
    expect(r.help).not.toContain('更正 email');
  });

  it('沒有寄出：平台不寄信，寫明取得連結自行轉交', () => {
    const r = rowOf({ state: 'not_delivered', mailBlock: 'mail_off', deliveries: [delivery({ result: 'not_sent', sentAt: null })] });
    expect(r.statusLabel).toBe('沒有寄出');
    expect(r.help).toContain('平台目前不寄信');
    expect(r.help).toContain('取得連結');
    expect(r.canResend).toBe(false);
    expect(r.canIssueLink).toBe(true);
  });

  it('沒有寄出：沒有電子檔，連結也不能用，寫明交付紙本', () => {
    const r = rowOf({ state: 'not_delivered', mailBlock: 'no_file', deliveries: [delivery({ result: 'not_sent', sentAt: null })] }, {}, { linkAvailable: false });
    expect(r.statusLabel).toBe('沒有交付紀錄');
    expect(r.help).toContain('沒有電子檔');
    expect(r.help).toContain('系統沒有這位的交付紀錄');
    expect(r.help).toContain('紙本');
    expect(r.canResend).toBe(false);
    expect(r.canIssueLink).toBe(false);
  });

  it('沒有寄出：能寄信卻沒寄（信不再寄出）：能重寄，也能取得連結', () => {
    const r = rowOf({ state: 'not_delivered', mailBlock: null, deliveries: [delivery({ result: 'cancelled', sentAt: null })] });
    expect(r.statusLabel).toBe('沒有寄出');
    expect(r.canResend).toBe(true);
    expect(r.canIssueLink).toBe(true);
    expect(r.help).toContain('重寄');
  });

  it('交付失敗：系統產生交付時出錯，寫明重寄或取得連結', () => {
    const r = rowOf({ state: 'delivery_error', deliveries: [], linkExpiresAt: null });
    expect(r.statusLabel).toBe('交付失敗');
    expect(r.tone).toBe('error');
    expect(r.help).toContain('重寄');
    expect(r.help).toContain('取得連結');
    expect(r.canResend).toBe(true);
  });

  it('功能上線前就送簽的案件：寫明系統沒有處理過，並給下一步', () => {
    const r = rowOf({ state: 'no_record', deliveries: [], linkExpiresAt: null });
    expect(r.statusLabel).toBe('沒有交付紀錄');
    expect(r.help).toContain('之前就已送簽，系統沒有處理過');
    expect(r.help).toContain('取得連結');
  });

  it('合約上沒有 Email 的承租人（沒有編號）：只能取得連結，指定收件人時用空值', () => {
    const r = rowOf({ partyId: null, email: null, state: 'not_delivered', mailBlock: 'no_email', deliveries: [] });
    expect(r.partyId).toBeNull();
    expect(r.canResend).toBe(false);
    expect(r.canIssueLink).toBe(true);
  });
});

describe('沒有權限與案件狀態', () => {
  it('沒有重寄與取得連結的權限：每一列都沒有操作，也不寫要按什麼', () => {
    const v = viewOf(status({ recipients: [recipient({ state: 'failed', deliveries: [delivery({ result: 'failed', sentAt: null, failureReason: '收件信箱無法投遞' })] })] }), { send: false });
    expect(v.recipients[0].canResend).toBe(false);
    expect(v.recipients[0].canIssueLink).toBe(false);
    expect(v.recipients[0].help).toContain('收件信箱無法投遞');
    expect(v.recipients[0].help).not.toContain('請重寄');
    expect(v.recipients[0].help).not.toContain('取得連結');
  });

  it('簽署中還有人沒交付：提醒在對方簽名前交付；寫的是提醒，不寫成必須先交付才能簽', () => {
    const v = viewOf(status({ recipients: [recipient({ state: 'not_delivered', mailBlock: 'mail_off', deliveries: [] }), recipient({ partyId: 'P2', name: '陳先生' })] }));
    expect(v.reminder).toBe('還有 1 位還沒交付。請在對方簽名前交付。');
    expect(JSON.stringify(v)).not.toMatch(/必須|才能簽|才可簽|已送達/);
  });

  it('全部都交付了：沒有提醒；取得連結也算交付', () => {
    expect(viewOf(status()).reminder).toBeNull();
    expect(viewOf(status({ recipients: [recipient({ state: 'link_issued', deliveries: [delivery({ origin: 'link', result: 'link_issued', sentAt: null })] })] })).reminder).toBeNull();
  });

  it('寄送中不算沒交付，不提醒', () => {
    expect(viewOf(status({ recipients: [recipient({ state: 'sending', deliveries: [delivery({ result: 'sending', sentAt: null })] })] })).reminder).toBeNull();
  });

  it('生效之後還有人沒交付：仍提醒，但不寫簽名前', () => {
    const v = viewOf(status({ recipients: [recipient({ state: 'delivery_error', deliveries: [], linkExpiresAt: null })] }), { caseState: 'active' });
    expect(v.reminder).toBe('還有 1 位還沒交付。');
  });

  it('沒有電子檔：不寫「還沒交付」，寫系統沒有交付紀錄，要交付紙本', () => {
    const v = viewOf(status({ linkAvailable: false, recipients: [recipient({ state: 'not_delivered', mailBlock: 'no_file', deliveries: [] })] }));
    expect(v.reminder).toBe('有 1 位沒有電子檔，系統沒有交付紀錄，要交付紙本。請在對方簽名前交付。');
    expect(v.reminder).not.toContain('還沒交付');
  });

  it('連結已過期、對方還沒下載的收件人，也列入提醒', () => {
    const v = viewOf(status({ recipients: [recipient({ linkExpiresAt: null }), recipient({ partyId: 'P2', name: '陳先生', state: 'link_issued', linkExpiresAt: null, deliveries: [delivery({ origin: 'link', result: 'link_issued', sentAt: null })] })] }));
    expect(v.reminder).toBe('還有 2 位還沒交付。請在對方簽名前交付。');
  });

  it('過期但已下載：不提醒', () => {
    expect(viewOf(status({ recipients: [recipient({ linkExpiresAt: null, firstDownloadedAt: '2026-12-23T03:00:00.000Z' })] })).reminder).toBeNull();
  });
});

describe('更正 Email 時的說明（#1051）', () => {
  const view = (over: Partial<ConsentRecipientStatus> = {}, extra: Partial<ConsentDeliveryStatus> = {}) => viewOf(status({ recipients: [recipient(over)], ...extra }));
  const noteOf = (v: ReturnType<typeof view>, partyId: string | null = 'P1') => correctEmailConsentNote('李小姐', v.recipients.find((r) => r.partyId === partyId), v.autoRedelivery);

  it('平台能寄信、有電子檔：autoRedelivery 為真', () => {
    expect(view().autoRedelivery).toBe(true);
    expect(view({ state: 'not_delivered', mailBlock: 'mail_off', deliveries: [] }).autoRedelivery).toBe(false);
    expect(view({}, { linkAvailable: false }).autoRedelivery).toBe(false);
  });

  it('先前真的寄出或取得過連結，而且能自動交付：寫連結立刻失效，系統會重新交付', () => {
    expect(noteOf(view())).toBe('先前交給李小姐的轉租同意確認書連結會立刻失效，系統會對新的 email 重新交付。');
  });

  it('先前有連結，但平台不寄信或沒有電子檔：寫連結失效，並請到交付區查看新收件人，不寫系統會重新交付', () => {
    const t = noteOf(view({ state: 'link_issued', mailBlock: 'mail_off', deliveries: [delivery({ origin: 'link', result: 'link_issued', sentAt: null })] }));
    expect(t).toContain('連結會立刻失效');
    expect(t).toContain('請到「轉租同意確認書的交付」查看新收件人的狀態');
    expect(t).not.toContain('重新交付');
  });

  it('先前沒有任何連結：不寫連結失效', () => {
    const none = view({ state: 'not_delivered', mailBlock: 'mail_off', deliveries: [delivery({ result: 'not_sent', sentAt: null })] });
    expect(noteOf(none)).toBe('更正後請到「轉租同意確認書的交付」查看新收件人的狀態。');
    expect(noteOf(none)).not.toContain('失效');
    const auto = view({ state: 'not_delivered', mailBlock: null, deliveries: [delivery({ result: 'cancelled', sentAt: null })] });
    expect(noteOf(auto)).toBe('系統會對新的 email 交付轉租同意確認書。');
  });

  it('這位不在交付名單（還沒送簽、不是轉租案件）：沒有說明', () => {
    expect(correctEmailConsentNote('李小姐', undefined, true)).toBeNull();
  });
});
