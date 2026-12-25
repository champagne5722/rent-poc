// 測試用：把平台文字和官方原文逐字比對（#862）。只忽略空白、底線、勾選與否和全形半形，其他差異都算不同。

import type { OfficialDeviation } from './index';

const HALF_TO_FULL: Readonly<Record<string, string>> = { '(': '（', ')': '）', ':': '：', ',': '，', ';': '；', '?': '？' };

export function canonical(text: string): string {
  return text
    .replace(/[\s_＿]/g, '')
    .replace(/■/g, '□')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[():,;?]/g, (ch) => HALF_TO_FULL[ch]);
}

/** 在官方原文套用某個位置登記的差異，回傳平台應有的文字。登記的原文不存在時拋出例外，避免登記過期。 */
export function withDeviations(official: string, where: string, deviations: readonly OfficialDeviation[]): string {
  return deviations
    .filter((d) => d.where === where)
    .reduce((text, d) => {
      const from = canonical(d.official);
      if (!text.includes(from)) throw new Error(`${where} 的官方原文沒有「${d.official}」`);
      return text.replace(from, canonical(d.ours));
    }, canonical(official));
}
