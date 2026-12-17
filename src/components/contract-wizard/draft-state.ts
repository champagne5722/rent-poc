/** 草稿的儲存狀態：none 是還沒建立草稿，saving 是儲存中，saved 是已儲存，unsaved 是改了還沒存，failed 是上一次儲存失敗。 */
export type DraftState = 'none' | 'saving' | 'saved' | 'unsaved' | 'failed';

export const DRAFT_STATE_TEXT: Record<DraftState, string> = {
  none: '按下一步後建立草稿',
  saving: '草稿儲存中',
  saved: '草稿已儲存',
  unsaved: '有變更尚未儲存，按下一步後儲存',
  failed: '草稿尚未儲存',
};
