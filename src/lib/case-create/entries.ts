// 新版哪幾種案件已有建立畫面（#946、#947）。其餘種類的入口由後續票接回：委託管理與委託租賃 #948。
// 入口（資產列表的列選單、資產詳情的動作）只列這裡有的種類，沒有畫面的不列出按了會失敗的按鈕。
const CREATE_SCREEN_KINDS: ReadonlySet<string> = new Set(['lease', 'master_lease', 'sublease']);

export const hasCreateScreen = (kind: string): boolean => CREATE_SCREEN_KINDS.has(kind);
