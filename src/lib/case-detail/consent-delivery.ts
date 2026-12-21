import type { CaseState } from '../case-model';
import { CASE_MEMBER_RELATION_LABELS } from '../labels/case-labels';
import { taipeiDateOf } from '../review-period';
import type { ConsentDeliveryRecord, ConsentDeliveryStatus, ConsentRecipientStatus } from '../sublease-consent-delivery/reads';
import type { CaseDetailConsentDelivery, CaseDetailConsentRecipient } from './view';

// 新版案件詳情的「轉租同意確認書的交付」（#1051，條例第 29 條第 2 項）。純函式，沒有 I/O。
// 事實由 getConsentDeliveryStatus（#1053）讀出，這裡只決定每位承租人與共同承租人寫成哪一種狀態、有哪些操作。
// 文字只寫系統知道的事：「已寄出」不寫成「已送達」，「已取得連結」不寫成對方已收到。
// 交付沒完成不擋下簽署：還沒交付只提醒，不寫成必須先交付才能簽。
// Email 已在同一列的標題下，說明不重複寫。

export const CONSENT_DELIVERY_WORDS = {
  withdrawn: '轉租契約書被拒簽或撤回，先前交付給承租人的連結已失效。重新送簽後會重新交付。',
  aborted: '案件已放棄，先前交付給承租人的連結已失效。',
} as const;

interface Context {
  /** 重寄與取得連結（`sublease_consent_delivery.send`）。沒有時看得到狀態，沒有操作。 */
  send: boolean;
  /** 能更正 email（`case_member.manage`）：只用來決定下一步的說明要不要提到更正。 */
  correctEmail: boolean;
  caseState: CaseState;
}

const day = (iso: string): string => taipeiDateOf(new Date(iso));

/** 真的把連結交到業者或收件人手上：信寄出，或業者取得連結。 */
const issued = (d: ConsentDeliveryRecord): boolean => d.result === 'sent' || d.result === 'link_issued';

/** 現在還沒交到對方手上的狀態。已寄出、已取得連結與寄送中不算：前兩者交付了，後者在路上。 */
const UNDELIVERED = new Set<ConsentRecipientStatus['state']>(['failed', 'not_delivered', 'delivery_error', 'no_record']);

/** 連結過期、對方也沒下載：交付過，但現在手上沒有能用的連結。 */
const expired = (r: ConsentRecipientStatus): boolean => (r.state === 'sent' || r.state === 'link_issued') && r.linkExpiresAt === null && !r.firstDownloadedAt;

/** 不能寄信的原因，寫成一句話。 */
function blockReason(r: ConsentRecipientStatus): string | null {
  switch (r.mailBlock) {
    case 'no_file':
      return '轉租同意確認書沒有電子檔，系統無法寄送，也不能取得連結。系統沒有這位的交付紀錄。';
    case 'no_email':
      return `${r.name}沒有可寄的 email，系統沒有寄信。`;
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
      return `請取得連結自行轉交${ctx.correctEmail && r.partyId !== null ? '，或在案件成員區更正 email' : ''}。`;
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
  const noFile = r.mailBlock === 'no_file';
  if (r.firstDownloadedAt) return { statusLabel: '已下載', tone: 'done', help: `這份文件已於 ${day(r.firstDownloadedAt)} 下載。` };
  const until = r.linkExpiresAt ? day(r.linkExpiresAt) : null;
  const valid = until && `連結有效到 ${until}`;
  switch (r.state) {
    case 'sending':
      return { statusLabel: '寄送中', tone: 'current', help: '交付信已排入寄送，寄出後這裡會顯示結果。' };
    case 'sent': {
      const sentOn = day(latest?.sentAt ?? latest?.createdAt ?? '');
      if (!valid) return { statusLabel: '已寄出', tone: 'current', help: join(`已於 ${sentOn} 寄出，連結已失效，這份文件還沒下載。`, next) };
      return { statusLabel: '已寄出', tone: 'done', help: `已於 ${sentOn} 寄出，${valid}，這份文件還沒下載。` };
    }
    case 'failed':
      return {
        statusLabel: '寄送失敗',
        tone: 'error',
        help: join(`寄送失敗${latest?.failureReason ? `：${latest.failureReason}` : ''}。`, until && `先前寄出的連結有效到 ${until}。`, next),
      };
    case 'link_issued': {
      const issuedOn = day(latest?.createdAt ?? '');
      if (!valid) return { statusLabel: '已取得連結', tone: 'current', help: join(`已於 ${issuedOn} 取得連結，連結已失效，這份文件還沒下載。`, ctx.send && linkAvailable && '請重新取得連結。') };
      return { statusLabel: '已取得連結', tone: 'current', help: join(`已於 ${issuedOn} 取得連結，${valid}。系統無法再顯示這個連結。`, ctx.send && linkAvailable && '還沒轉交時請重新取得連結。', '下載後這裡會顯示日期。') };
    }
    case 'not_delivered':
      return { statusLabel: noFile ? '沒有交付紀錄' : '沒有寄出', tone: 'current', help: join(blockReason(r) ?? '系統沒有寄出這一份。', next) };
    case 'delivery_error':
      return { statusLabel: noFile ? '沒有交付紀錄' : '交付失敗', tone: noFile ? 'current' : 'error', help: noFile ? join(blockReason(r), next) : join('系統產生交付時出錯，沒有留下交付紀錄。', blockReason(r), next) };
    case 'no_record':
      return { statusLabel: '沒有交付紀錄', tone: 'current', help: join('這件案件在系統開始交付轉租同意確認書之前就已送簽，系統沒有處理過。', blockReason(r), next) };
  }
}

/** 還有人沒交付的提醒。沒有電子檔的人另外寫：系統沒有他們的交付紀錄，要交付紙本。 */
function reminderOf(recipients: ConsentRecipientStatus[], ctx: Context): string | null {
  const pending = recipients.filter((r) => !r.firstDownloadedAt && (UNDELIVERED.has(r.state) || expired(r)));
  const paper = pending.filter((r) => r.mailBlock === 'no_file').length;
  const electronic = pending.length - paper;
  if (pending.length === 0) return null;
  return join(electronic > 0 && `還有 ${electronic} 位還沒交付。`, paper > 0 && `有 ${paper} 位沒有電子檔，系統沒有交付紀錄，要交付紙本。`, ctx.caseState === 'signing' && '請在對方簽名前交付。');
}

/**
 * 沒有這一區（回 null）：還沒送簽，也沒有先前真的寄出或取得過連結的交付。
 * 不適用但有先前的交付（被拒簽、撤回或案件放棄）：只寫連結已失效，沒有收件人與操作。
 */
export function consentDeliveryView(status: ConsentDeliveryStatus, ctx: Context): CaseDetailConsentDelivery | null {
  const formerIssued = status.formerDeliveries.filter(issued).length;
  if (!status.applicable) {
    if (formerIssued === 0) return null;
    return { applicable: false, autoRedelivery: false, recipients: [], note: ctx.caseState === 'aborted' ? CONSENT_DELIVERY_WORDS.aborted : CONSENT_DELIVERY_WORDS.withdrawn, formerNote: null, reminder: null };
  }
  const recipients = status.recipients.map((r): CaseDetailConsentRecipient => ({
    partyId: r.partyId,
    name: r.name,
    relationLabel: CASE_MEMBER_RELATION_LABELS[r.relation],
    email: r.email,
    queued: r.state === 'sending',
    hadLink: r.deliveries.some(issued),
    ...words(r, ctx, status.linkAvailable),
    // 重寄要有可寄的信箱；寄送中再寄會重複。取得連結要有電子檔
    canResend: ctx.send && r.mailBlock === null && r.state !== 'sending',
    canIssueLink: ctx.send && status.linkAvailable,
  }));
  return {
    applicable: true,
    autoRedelivery: status.linkAvailable && !status.recipients.some((r) => r.mailBlock === 'mail_off'),
    recipients,
    note: null,
    formerNote: formerIssued > 0 ? `先前寄出或取得過連結的交付有 ${formerIssued} 筆（更正 email 前，或已被拒簽、撤回的合約），連結都已失效。` : null,
    reminder: reminderOf(status.recipients, ctx),
  };
}

/**
 * 更正 email 的確認內容裡，轉租同意確認書的部分。recipient 是被更正的這位在交付區的那一列；找不到（還沒送簽、不是轉租案件）回 null。
 * 只有真的寄出或取得過連結，才寫先前的連結會失效；只有平台能寄信、有電子檔，才寫系統會重新交付。
 */
export function correctEmailConsentNote(name: string, recipient: Pick<CaseDetailConsentRecipient, 'hadLink'> | undefined, autoRedelivery: boolean): string | null {
  if (!recipient) return null;
  const look = '更正後請到「轉租同意確認書的交付」查看新收件人的狀態。';
  if (recipient.hadLink) return autoRedelivery ? `先前交給${name}的轉租同意確認書連結會立刻失效，系統會對新的 email 重新交付。` : `先前交給${name}的轉租同意確認書連結會立刻失效。${look}`;
  return autoRedelivery ? '系統會對新的 email 交付轉租同意確認書。' : look;
}
