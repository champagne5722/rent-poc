import type { AssignState } from '../../components/contract-draft/practitioner-assigner';
import type { SaveState } from '../../components/contract-draft/draft-saver';

// 草稿頁儲存狀態的文字（#1281）。承租人 Email 格式不對時，存檔把這一欄存成空白（draftPayload），其他欄位照存，
// 所以狀態不得寫成「已儲存」，要說草稿目前沒有承租人 Email。

const HELD_TEXT = '承租人 Email 的格式不對，草稿目前沒有承租人 Email';

export function saveStatusText({ readOnly, state, emailHeld, assign }: { readOnly: boolean; state: SaveState; emailHeld: boolean; assign?: AssignState }): string | null {
  if (readOnly) return null;
  // 執業人員的指派是另一個儲存（#1282）：它還沒存好時，欄位都已儲存也不寫已儲存
  if (assign && state.kind !== 'error') {
    if (assign.kind === 'error') return `儲存失敗：${assign.message}`;
    if (assign.kind === 'saving' && state.kind !== 'saving') return '儲存中…';
    if (assign.kind === 'loading' && state.kind !== 'saving') return '正在讀取執業人員的最新內容…';
    if (assign.kind === 'reread_failed') return assign.message;
    if (assign.kind === 'incomplete' && state.kind !== 'saving') return '執業人員還沒選完，尚未儲存';
  }
  switch (state.kind) {
    case 'saving':
      return '儲存中…';
    case 'error':
      return `儲存失敗：${state.message}`;
    case 'saved':
    case 'dirty':
    case 'idle':
      if (emailHeld) return HELD_TEXT;
      return state.kind === 'saved' ? '已儲存' : state.kind === 'dirty' ? '還沒儲存' : '變更會自動儲存';
  }
}
