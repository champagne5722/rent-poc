// 屋主處理申請的畫面上，含法律效果或隱私的固定文字（#1538）。原文不改。舊的後台元件與屋主連結頁的官方版畫面共用，只寫一份。

/** 代填資料的登錄效力。含法律效果。 */
export const DRAFT_NOTE = '確認後，這份資料成為你的登錄申請。平台核對謄本通過後，物件才成立。確認前，這些資料不算登錄。';

/** 選租賃單位的資格與可見性。含隱私。 */
export const UNIT_PICK_NOTE = '只有物件已成立的租賃單位能選，一次能選多個。送出前，業者看不到你選的租賃單位。';

/** 物件成立的條件，放在上傳控制項之前。含法律效果。 */
export const TRANSCRIPT_NOTE = '上傳第二類謄本，平台核對後，物件才會成立。';

/** 動作完成後的提示。舊的後台元件與屋主連結頁的官方版畫面共用。 */
export const SUBMITTED_TEXT = '申請已送出';
export const WITHDRAWN_TEXT = '申請已收回';
export const ENDED_TEXT = '申請已結束';

/** 確認代填資料之後，業者代傳的謄本的去向。 */
export type DraftTranscriptOutcome = 'forwarded' | 'not_forwarded' | 'declined' | 'none';

export const TRANSCRIPT_OUTCOME_TEXT: Record<DraftTranscriptOutcome, string | null> = {
  forwarded: '業者代傳的謄本已轉成你的謄本，送平台核對。核對完成後，會用站內通知告訴你。',
  not_forwarded: '業者代傳的謄本沒有轉入。需要核對時，請自己上傳謄本。',
  declined: '你選了不同意，謄本不會轉給平台。需要核對時，請自己上傳謄本。',
  none: null,
};

// 畫面上把使用者的資料與固定的字連在一起的句子。寫在這裡，畫面元件的原始碼就沒有夾著資料的樣板字串。
export const requestTitle = (practiceName: string, kindLabel: string): string => `${practiceName} 的${kindLabel}`;
export const practiceSummary = (taxId: string, kinds: string): string => `統編 ${taxId}，已驗證的業別：${kinds}`;
export const unitCountText = (count: number): string => `${count} 個`;
export const pickedCountText = (count: number): string => `已選 ${count} 個租賃單位`;
export const unitLineText = (name: string, kindText: string): string => `${name}（${kindText}）`;
export const unitMetaText = (kindText: string, address: string): string => `${kindText}，${address}`;
export const displayCodeText = (code: string): string => `顯示編碼 ${code}`;
export const endedAtText = (time: string, closedBy: string): string => `${time}，${closedBy}`;
export const toRegistrationLabel = (name: string): string => `前往登錄申請（${name}）`;
/** 兩份告知各有一顆「不同意」：看得見的字不變，後面寫出是哪一份告知，讀屏才分得出來。 */
export const objectButtonLabel = (visible: string, noticeTitle: string): string => `${visible}（${noticeTitle}）`;
