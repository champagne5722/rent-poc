// 附件二沒有送出的原因與說明（#1672、#1673）。重送附件二的 API、契約書送簽的 API 與文件頁的回饋用同一份。

/** 附件二沒有送出的原因。`consent_unsent` 是其他原因，例如簽署服務商拒絕，能在案件頁重送。 */
export type ConsentFailureCode = 'case_abandoned' | 'consent_source_changed' | 'consent_already_sent' | 'consent_unsent';

/** 在案件頁單獨重送時，已經有人送出。 */
export const CONSENT_ALREADY_SENT_MESSAGE = '附件二已經有人送出，請重新整理頁面';

/** 和契約書一起送簽：契約書已送出，附件二沒有送出。 */
export const CONSENT_FAILURE_TEXT: Readonly<Record<ConsentFailureCode, string>> = {
  case_abandoned: '包租契約書送出之後，案件被放棄了，附件二（轉租同意確認書）沒有送出',
  consent_source_changed: '包租契約書送出之後已撤回、被拒簽或換成新的一份，附件二（轉租同意確認書）沒有送出。附件二會和新的契約書一起送出',
  consent_already_sent: '包租契約書已送出。附件二（轉租同意確認書）已經由其他人送出，請到案件頁確認',
  consent_unsent: '包租契約書已送出，附件二（轉租同意確認書）沒有送出。請到案件頁重送附件二',
};

export const isConsentFailureCode = (value: unknown): value is ConsentFailureCode => typeof value === 'string' && Object.hasOwn(CONSENT_FAILURE_TEXT, value);
