// 知識庫的語意對照：狀態、目標、Phase、角色各用哪個顏色與文字。
// 顏色的實際值在 src/index.css 的 --tone-* 與 --status-*，這裡只指向變數。改對照只改這個檔。

export type StatusKey = "Backlog" | "To do" | "In progress" | "Done"
export const STATUS_ORDER: StatusKey[] = ["In progress", "To do", "Backlog", "Done"]
export const STATUS: Record<StatusKey, { label: string; hint: string }> = {
  Backlog: { label: "Backlog", hint: "只有方向，還沒有規格" },
  "To do": { label: "待辦", hint: "規格已定或已拆票，還沒開始實作" },
  "In progress": { label: "進行中", hint: "有規格正在實作" },
  Done: { label: "完成", hint: "工作票全部完成並已併入 dev" },
}
export const statusLabel = (s?: string) => (s && s in STATUS ? STATUS[s as StatusKey].label : s ?? "讀取中")

/** 圖的狀態沿用同一套狀態圖示：定案＝完成，待畫＝Backlog。 */
export const DIAGRAM_STATUS: Record<string, StatusKey> = { 定案: "Done", 待畫: "Backlog" }
/** 報告的狀態：現行＝完成，舊版參考＝Backlog（可能和現在的決定不一致）。 */
export const REPORT_STATUS: Record<string, StatusKey> = { 現行: "Done", 舊版參考: "Backlog" }

export const GOAL_TONE: Record<string, string> = {
  管理資產: "var(--tone-orange)",
  讓資產流動: "var(--tone-blue)",
  用合約保障: "var(--tone-green)",
  平台能營運: "var(--tone-gray)",
  開發商業模式: "var(--tone-purple)",
}
export const GOAL_NOTE: Record<string, string> = {
  管理資產: "讓屋主把資產登記清楚：誰擁有、有哪些東西。",
  讓資產流動: "讓資產能出租、委託、包租，每一件事都成立案件。",
  用合約保障: "每一次流動都簽合約，簽署人與共有人的同意都有證據。",
  平台能營運: "使用者能註冊使用，平台營運者能管理。",
  開發商業模式: "前台找房、媒合與金流，是之後收入的來源。",
}
export const PHASE_TONE: Record<string, string> = { "Phase 1": "var(--tone-blue)", "Phase 2": "var(--tone-gray)" }

/** 使用者旅程矩陣的角色。 */
export const ROLE: Record<string, { name: string; tone: string }> = {
  O: { name: "陳太太", tone: "var(--tone-orange)" },
  B: { name: "經紀", tone: "var(--tone-blue)" },
  M: { name: "代管", tone: "var(--tone-green)" },
  L: { name: "包租", tone: "var(--tone-gray)" },
}

export const GH = "https://github.com/champagne5722/rent-poc"
