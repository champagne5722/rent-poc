import type { CaseState } from '../case-model';
import { CASE_MEMBER_RELATION_LABELS } from '../labels/case-labels';
import { taipeiDateOf } from '../review-period';
import type { ConsentDeliveryRecord, ConsentDeliveryStatus, ConsentRecipientStatus } from '../sublease-consent-delivery/reads';
import type { CaseDetailConsentDelivery, CaseDetailConsentRecipient } from './view';

// 新版案件詳情的「轉租同意確認書的交付」（#1051，條例第 29 條第 2 項）。純函式，沒有 I/O。
// 事實由 getConsentDeliveryStatus（#1053）讀出，這裡只決定每位承租人與共同承租人寫成哪一種狀態、有哪些操作。
// 文字只寫系統知道的事：「已寄出」不寫成「已送達」，「已取得連結」不寫成對方已收到。
// 交付沒完成不擋下簽署：還沒交付只提醒，不寫成必須先交付才能簽。

export const CONSENT_DELIVERY_WORDS = {
  withdrawn: '轉租契約書被拒簽或撤回，先前交付給承租人的連結已失效。重新送簽後會重新交付。',
  aborted: '案件已放棄，先前交付給承租人的連結已失效。',
} as const;

interface Context {
  /** 重寄與取得連結（`sublease_consent_delivery.send`）。沒有時看得到狀態，沒有操作。 */
  send: boolean;
  /** 能更正 Email（`case_member.manage`）：只用來決定下一步的說明要不要提到更正。 */
  correctEmail: boolean;
  caseState: CaseState;
}

const day = (iso: string): string => taipeiDateOf(new Date(iso));

/** 現在還沒把文件交到對方手上的狀態。已寄出、已取得連結與寄送中不算：前兩者交付了，後者在路上。 */
const UNDELIVERED = new Set<ConsentRecipientStatus['state']>(['failed', 'not_delivered', 'delivery_error', 'no_record']);

/** 不能寄信的原因，寫成一句話。 */
function blockReason(r: ConsentRecipientStatus): string | null {
  switch (r.mailBlock) {
    case 'no_file':
      return '轉租同意確認書沒有電子檔，系統無法寄送，也不能取得連結。';
    case 'no_email':
      return `${r.name}沒有可寄的 Email，系統沒有寄信。`;
    case 'mail_off':
      return '平台目前不寄信，系統沒有寄出。';
    default:
      return null;
  }
}

/** 業者下一步能做什麼。沒有操作的權限時不寫，避免要人按不存在的按鈕。 */
function nextStep(r: ConsentRecipientStatus, ctx: Context, linkAvailable: boolean): string {
  if (!ctx.send) return '';
  switch (r.mailBlock) {
    case 'no_file':
      return '請交付紙本。';
    case 'no_email':
      return `請取得連結自行轉交${ctx.correctEmail && r.partyId !== null ? '，或在案件成員區更正 Email' : ''}。`;
    case 'mail_off':
      return '請取得連結自行轉交。';
    default:
      return linkAvailable ? '請重寄，或取得連結自行轉交。' : '請重寄。';
  }
}

const join = (...parts: (string | false | null | undefined)[]): string => parts.filter((p): p is string => typeof p === 'string' && p !== '').join('');

function words(r: ConsentRecipientStatus, ctx: Context, linkAvailable: boolean): Pick<CaseDetailConsentRecipient, 'statusLabel' | 'tone' | 'help'> {
  const latest: ConsentDeliveryRecord | undefined = r.deliveries[0];
  const next = nextStep(r, ctx, linkAvailable);
  const to = latest?.recipientEmail ?? r.email;
  if (r.firstDownloadedAt) return { statusLabel: '已下載', tone: 'done', help: `對方已於 ${day(r.firstDownloadedAt)} 下載。` };
  const valid = r.linkExpiresAt ? `連結有效到 ${day(r.linkExpiresAt)}` : null;
  switch (r.state) {
    case 'sending':
      return { statusLabel: '寄送中', tone: 'current', help: join('交付信已排入寄送', to && `（${to}）`, '，寄出後這裡會顯示結果。') };
    case 'sent': {
      const sentOn = day(latest?.sentAt ?? latest?.createdAt ?? '');
      if (!valid) return { statusLabel: '已寄出', tone: 'current', help: join(`已於 ${sentOn} 寄到 ${to ?? '收件人'}，連結已失效，對方還沒下載。`, next) };
      return { statusLabel: '已寄出', tone: 'done', help: `已於 ${sentOn} 寄到 ${to ?? '收件人'}，${valid}，對方還沒下載。` };
    }
    case 'failed':
      return {
        statusLabel: '寄送失敗',
        tone: 'error',
        help: join(`寄送失敗${latest?.failureReason ? `：${latest.failureReason}` : ''}。`, valid && `先前寄出的連結有效到 ${day(r.linkExpiresAt!)}。`, next),
      };
    case 'link_issued': {
      const issuedOn = day(latest?.createdAt ?? '');
      if (!valid) return { statusLabel: '已取得連結', tone: 'current', help: join(`已於 ${issuedOn} 取得連結，連結已失效，對方還沒下載。`, ctx.send && linkAvailable && '請重新取得連結。') };
      return { statusLabel: '已取得連結', tone: 'current', help: `已於 ${issuedOn} 取得連結，${valid}。對方下載後這裡會顯示日期。` };
    }
    case 'not_delivered':
      return { statusLabel: '沒有寄出', tone: 'current', help: join(blockReason(r) ?? '系統沒有寄出這一份。', next) };
    case 'delivery_error':
      return { statusLabel: '交付失敗', tone: 'error', help: join('系統產生交付時出錯，沒有留下交付紀錄。', blockReason(r), next) };
    case 'no_record':
      return { statusLabel: '沒有交付紀錄', tone: 'current', help: join('這件案件在系統開始交付轉租同意確認書之前就已送簽，系統沒有處理過。', blockReason(r), next) };
  }
}

/**
 * 沒有這一區（回 null）：還沒送簽，也沒有先前的交付。
 * 不適用但有先前的交付（被拒簽、撤回或案件放棄）：只寫連結已失效，沒有收件人與操作。
 */
export function consentDeliveryView(status: ConsentDeliveryStatus, ctx: Context): CaseDetailConsentDelivery | null {
  if (!status.applicable) {
    if (status.formerDeliveries.length === 0) return null;
    return { applicable: false, recipients: [], note: ctx.caseState === 'aborted' ? CONSENT_DELIVERY_WORDS.aborted : CONSENT_DELIVERY_WORDS.withdrawn, formerNote: null, reminder: null };
  }
  const recipients = status.recipients.map((r): CaseDetailConsentRecipient => ({
    partyId: r.partyId,
    name: r.name,
    relationLabel: CASE_MEMBER_RELATION_LABELS[r.relation],
    email: r.email,
    state: r.state,
    ...words(r, ctx, status.linkAvailable),
    // 重寄要有可寄的信箱；寄送中再寄會重複。取得連結要有電子檔
    canResend: ctx.send && r.mailBlock === null && r.state !== 'sending',
    canIssueLink: ctx.send && status.linkAvailable,
  }));
  const pending = status.recipients.filter((r) => UNDELIVERED.has(r.state) && !r.firstDownloadedAt).length;
  return {
    applicable: true,
    recipients,
    note: null,
    formerNote: status.formerDeliveries.length > 0 ? `先前的交付有 ${status.formerDeliveries.length} 筆（更正 Email 前，或已被拒簽、撤回的合約），連結都已失效。` : null,
    reminder: pending > 0 ? `還有 ${pending} 位還沒交付。${ctx.caseState === 'signing' ? '請在對方簽名前交付。' : ''}` : null,
  };
}
