import { notify, NotifyInputError, type NotifyReceipt } from '../notifications';
import type { OrgTx } from '../pg/with-tx';
import { KIND_LABEL } from './messages';
import type { MandateRequestKind } from './status';
import { formatMonthDay } from './view';
import { BRAND_NAME } from '../brand-name';

// 物件成立時，通知屋主，並提示「你還有一份申請沒送出」（MIL-224）。
// 兩個成立點共用：營運者判定通過（ownership/desk.ts），營運者決定後來的成立或並存（ownership/conflict.ts）。
// 這裡只做加法：站內通知與 email 的文字、收件人、查詢。判定、成立與通知的種類不在這裡。
//
// 規則：
// - 一律在屋主組織的交易內呼叫（成立點的 operator 脈絡，app.org_id 是屋主組織）。通知與 email 只寫進這個組織，
//   收件人只來自這個組織的成員。業者組織的操作不會走到這裡，所以業者不可能經平台寄信給屋主。
// - 每一次物件成立都寄 email，內容是「你的物件已成立」。收件人是上傳謄本的那位成員，找不到時寄給組織的每位管理員。
// - 屋主有一份還沒送出而且連結還有效的申請時，站內通知與 email 多一段提示，連結指向 /requests/<申請 ID>。
//   連結已過期時不提申請（那份申請已經不能送出）。
// - 文字只提業者名稱（屋主在申請頁本來就看得到）與申請種類。不含建號、不含其他人的任何資料、不含連結碼。
// - 提交交易之後，呼叫端用回傳的 receipts 呼叫 dispatchNotificationEmail。待法務確認：通知與 email 的文字。

/** 寄件名義：平台。 */
export const ESTABLISHED_MAIL_FROM = BRAND_NAME;
export const ESTABLISHED_MAIL_SUBJECT = '物件已成立';

/** 屋主還沒送出而且連結還有效的申請。 */
export interface PendingRequestHint {
  requestId: string;
  kind: MandateRequestKind;
  practiceName: string;
  linkExpiresAt: Date;
}

export interface EstablishFacts {
  /** 最新的一份。沒有時是 null。 */
  hint: PendingRequestHint | null;
  /** email 收件人：上傳謄本的那位成員，找不到時是組織的每位管理員。可能是空陣列。 */
  recipients: string[];
}

/** 這個節點對應的物件上，屋主還沒送出而且連結還有效的申請，最新的一份。資料庫函式只看脈絡組織自己的申請。 */
export async function pendingRequestForNode(tx: OrgTx, nodeId: string, now: Date): Promise<PendingRequestHint | null> {
  const { rows } = await tx.query<{ request_id: string; kind: MandateRequestKind; practice_name: string; link_expires_at: Date }>(
    'SELECT * FROM registry.pending_request_for_node($1, $2)',
    [nodeId, now],
  );
  const row = rows[0];
  return row ? { requestId: row.request_id, kind: row.kind, practiceName: row.practice_name, linkExpiresAt: row.link_expires_at } : null;
}

/** 收件人：節點最後一次送件的上傳者。沒有時是脈絡組織的每位管理員。只讀脈絡組織自己的資料。 */
export async function establishRecipients(tx: OrgTx, nodeId: string): Promise<string[]> {
  const uploader = await tx.query<{ email: string }>(
    `SELECT p.email FROM org.ownership_submissions s JOIN control.parties p ON p.id = s.uploaded_by
      WHERE s.node_id = $1 ORDER BY s.seq DESC LIMIT 1`,
    [nodeId],
  );
  if (uploader.rows[0]) return [uploader.rows[0].email];
  const admins = await tx.query<{ email: string }>(
    `SELECT DISTINCT p.email
       FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.parties p ON p.id = u.party_id
      WHERE m.org_id = current_setting('app.org_id', true) AND m.role = 'admin'
      ORDER BY p.email`,
  );
  return admins.rows.map((row) => row.email);
}

export async function loadEstablishFacts(tx: OrgTx, nodeId: string, now: Date): Promise<EstablishFacts> {
  return { hint: await pendingRequestForNode(tx, nodeId, now), recipients: await establishRecipients(tx, nodeId) };
}

/** 站內通知多出的提示。每句 40 字以內。 */
export function hintSentences(hint: PendingRequestHint): string {
  return `你還有一份「${hint.practiceName}」的${KIND_LABEL[hint.kind]}還沒送出。請在 ${formatMonthDay(hint.linkExpiresAt.toISOString())}前回到申請頁，選擇租賃單位並送出。`;
}

/** 站內通知本文：原本的文字，加上提示（有申請時）。 */
export function establishedBody(baseBody: string, hint: PendingRequestHint | null): string {
  return hint ? `${baseBody}${hintSentences(hint)}` : baseBody;
}

/** 申請頁的站內路徑。有申請時指向申請，沒有時用呼叫端原本的連結。 */
export function establishedLinkPath(fallback: string | undefined, hint: PendingRequestHint | null): string | undefined {
  return hint ? `/requests/${hint.requestId}` : fallback;
}

/** email 本文。連結用 APP_ORIGIN（部署環境必須設定）。沒設定時不放網址，請收件人登入後到申請頁。 */
export function establishedEmailText(hint: PendingRequestHint | null, origin: string | undefined = process.env.APP_ORIGIN): string {
  const lines = ['平台已比對出租權源文件，你的物件已成立。登入後可以建立案件。'];
  if (hint) {
    lines.push(hintSentences(hint));
    lines.push(origin ? `申請頁：${origin.replace(/\/+$/, '')}/requests/${hint.requestId}` : '登入後，到「申請」頁面就能找到這份申請。');
  }
  return lines.join('\n');
}

export interface EstablishNotifyInput {
  kind: string;
  title: string;
  /** 站內通知的本文（已含提示）。inApp 是 false 時不寫。 */
  body: string;
  linkPath?: string;
  /** 是否由這裡寫站內通知。成立點 B 的站內通知由資料庫函式寫，這裡只寄 email。 */
  inApp: boolean;
}

/**
 * 寫站內通知（inApp 時）與 email。每位收件人一封，站內通知只掛在第一則。
 * email 輸入不合格（NotifyInputError，例如收件人格式錯誤）時略過那一封，不讓判定回滾。
 */
export async function notifyEstablished(tx: OrgTx, input: EstablishNotifyInput, facts: EstablishFacts): Promise<NotifyReceipt[]> {
  const text = establishedEmailText(facts.hint);
  const receipts: NotifyReceipt[] = [];
  let inAppDone = !input.inApp;
  if (input.inApp && facts.recipients.length === 0) {
    receipts.push(await notify(tx, { kind: input.kind, title: input.title, body: input.body, linkPath: input.linkPath }));
    return receipts;
  }
  for (const to of facts.recipients) {
    try {
      receipts.push(
        await notify(tx, {
          kind: input.kind,
          title: input.title,
          body: input.body,
          linkPath: input.linkPath,
          inApp: !inAppDone,
          email: { to, from: ESTABLISHED_MAIL_FROM, subject: ESTABLISHED_MAIL_SUBJECT, text, caseId: null },
        }),
      );
      inAppDone = true;
    } catch (error) {
      if (!(error instanceof NotifyInputError)) throw error;
    }
  }
  if (!inAppDone) receipts.push(await notify(tx, { kind: input.kind, title: input.title, body: input.body, linkPath: input.linkPath }));
  return receipts;
}
