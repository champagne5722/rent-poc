import { newUlid } from '../pg/ulid';
import { assertValidMessage, attachmentInfo, type MailAttachment, type Mailer, type SentMail } from './types';

// Mock adapter：測試用，不寫 log，把寄出的信留在陣列裡讓測試檢查。

/** 測試要讀附件內容時用 files。SentMail 本身只留附件的檔名、類型與大小。 */
export type MockSentMail = SentMail & { files: MailAttachment[] };

export interface MockMailer extends Mailer {
  readonly sent: readonly MockSentMail[];
  /** 讓下一次 send 丟指定的錯，用來測寄信失敗。 */
  failNext(error?: Error): void;
  reset(): void;
}

export function createMockMailer(): MockMailer {
  const sent: MockSentMail[] = [];
  let pendingFailure: Error | null = null;
  return {
    sent,
    async send(message) {
      assertValidMessage(message);
      if (pendingFailure) {
        const error = pendingFailure;
        pendingFailure = null;
        throw error;
      }
      const id = newUlid();
      const { attachments, ...rest } = message;
      sent.push({ ...rest, id, sentAt: new Date(), files: attachments ?? [], ...(attachments ? { attachments: attachmentInfo(attachments) } : {}) });
      return { id };
    },
    async listSent() {
      return [...sent].reverse();
    },
    failNext(error = new Error('寄信失敗（測試）')) {
      pendingFailure = error;
    },
    reset() {
      sent.length = 0;
      pendingFailure = null;
    },
  };
}
