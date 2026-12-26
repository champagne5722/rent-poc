// 謄本區塊畫面上把資料與固定的字連在一起的句子（#1538）。寫在這裡，畫面元件的原始碼就沒有夾著資料的樣板字串。

export const consentAgreedText = (title: string): string => `你已同意「${title}」。`;
export const latestSubmissionTitle = (seq: number): string => `最新一次送件（第 ${seq} 次）`;
export const submissionFileText = (name: string, size: string): string => `${name}（${size}）`;
/** 出租權限條款的字數計數，例如「12 / 500」。 */
export const trustCountText = (count: number, max: number): string => `${count} / ${max}`;
