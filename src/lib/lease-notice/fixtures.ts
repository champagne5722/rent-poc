// 測試、種子與走查用的住宅租賃契約 v7 選擇項目（#1335）：每一項都選好，送簽前不缺。

import type { LeaseNoticeTerms } from '../types';

export const FILLED_LEASE_NOTICE_TERMS: LeaseNoticeTerms = {
  restoreOnReturn: 'restore',
  earlyTermination: 'not_allowed',
  electronicNotice: 'agreed',
  electronicNoticeWays: ['email'],
  notarization: 'not_agreed',
};

/** 包租契約書 v6 用的：多了供他人居住與室內裝修的同意，不同意裝修時沒有返還方式（#1316）。轉租契約書 v5 用 FILLED_LEASE_NOTICE_TERMS。 */
export const FILLED_MASTER_LEASE_NOTICE_TERMS: LeaseNoticeTerms = {
  otherUse: 'not_allowed',
  renovation: 'not_allowed',
  earlyTermination: 'not_allowed',
  electronicNotice: 'agreed',
  electronicNoticeWays: ['email'],
  notarization: 'not_agreed',
};
