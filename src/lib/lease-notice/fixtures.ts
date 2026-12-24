// 測試、種子與走查用的住宅租賃契約 v7 選擇項目（#1335）：每一項都選好，送簽前不缺。

import type { LeaseNoticeTerms } from '../types';

export const FILLED_LEASE_NOTICE_TERMS: LeaseNoticeTerms = {
  restoreOnReturn: 'restore',
  earlyTermination: 'not_allowed',
  electronicNotice: 'agreed',
  electronicNoticeWays: ['email'],
  notarization: 'not_agreed',
};
