// 知識庫的資料。設計是唯一的單元：一個設計就是一篇長報告，裡面放圖冊的主題（含圖）、相關報告與待畫的圖。
// 圖與主題來自設計圖冊（docs/design-atlas，建置時由 scripts/sync.mjs 產生），圖冊只在知識庫看，歸到哪個設計看 designs.json，報告的標題看 reports.json。
import atlas from "./generated/atlas.json"
import links from "./generated/links.json"
import designFile from "./designs.json"
import reportFile from "./reports.json"

/** 發佈時帶入的成品網址（links.local.json）。本機預覽時是空的，頁面改用文字說明。 */
export type Links = { progress?: string; sheet?: string; reports?: Record<string, string> }
export const LINKS = links as Links

export type Diagram = { id: string; code: string; cat: string; title: string; question: string; date: string; basis: string; topic: string; img: string }
export type Topic = { id: string; title: string; group: string; intro: string; diagrams: Diagram[] }
export type Report = { id: string; title: string; kind: string; date: string; status: string; about: string }
export type Gap = { id: string; name: string; question: string; type: string }
export type Design = { id: string; name: string; cat: string; question: string; topics: Topic[]; current: Report[]; old: Report[]; gaps: Gap[]; updated: string }

type A = {
  diagrams: Omit<Diagram, "img" | "code">[]
  topics: Omit<Topic, "diagrams">[]
  cats: { id: string; name: string; about: string }[]
  rule: string
  overview: string
  next: { title: string; text: string }[]
  updates: { date: string; text: string; codes: string[] }[]
  adrs: { no: string; file: string; title: string; status: string }[]
}
const AT = atlas as unknown as A

export const diagrams: Diagram[] = AT.diagrams.map((d) => ({ ...d, code: d.id, id: d.id.toLowerCase(), img: `img/${d.id.toLowerCase()}.png` }))
export const topics: Topic[] = AT.topics.map((t) => ({ ...t, diagrams: diagrams.filter((d) => d.topic === t.id) }))
export const reports = (reportFile as { reports: Report[] }).reports
export const reportHref = (r: Report) => LINKS.reports?.[r.title]
/** 圖冊的分類與說明。 */
export const cats = AT.cats
/** 換圖的規則。 */
export const atlasRule = AT.rule
/** 圖冊的全貌圖（SVG 原始碼）。 */
export const overview = AT.overview
/** 圖和使用者的想法不同時怎麼辦。 */
export const nextSteps = AT.next
/** 圖冊的全部更新紀錄，新的在前。 */
export const updates = AT.updates
/** docs/adr 的全部決策紀錄。 */
export const adrs = AT.adrs

/** 還沒畫的圖。畫好、定案、放進圖冊之後從這裡拿掉，它就會以圖的身分出現在設計裡。 */
export const gaps: Gap[] = [
  { id: "gap-context", type: "脈絡圖", name: "系統脈絡圖", question: "平台與點點簽、承租人、業者之間交換什麼" },
  { id: "gap-case-states", type: "狀態圖", name: "案件狀態圖", question: "每種案件有哪些狀態、什麼事件讓它前進或退回" },
  { id: "gap-owner-journey", type: "使用者旅程", name: "屋主的旅程", question: "陳太太從登錄物件到收租，每一步面對誰" },
  { id: "gap-blueprint", type: "服務藍圖", name: "業者的服務藍圖", question: "前台、後台、系統外三層怎麼銜接" },
  { id: "gap-listing", type: "決策樹", name: "誰能刊登", question: "哪一方在什麼條件下能刊登租屋" },
  { id: "gap-repair", type: "決策樹", name: "報修送給誰", question: "小林報修時，由哪一方收到並處理" },
  { id: "gap-signing", type: "泳道圖", name: "簽章順序", question: "每種契約由誰送簽、誰依序簽章" },
]

type DF = { progress: string[]; designs: { id: string; name: string; cat: string; question: string; atlas: string[]; reports: string[]; gaps: string[] }[] }
const DFILE = designFile as DF

export const designs: Design[] = DFILE.designs.map((x) => {
  const ts = x.atlas.map((id) => topics.find((t) => t.id === id)!).filter(Boolean)
  const rs = x.reports.map((id) => reports.find((r) => r.id === id)!).filter(Boolean)
  const dates = [...ts.flatMap((t) => t.diagrams.map((d) => d.date)), ...rs.map((r) => r.date)].sort()
  return {
    id: x.id, name: x.name, cat: x.cat, question: x.question, topics: ts,
    current: rs.filter((r) => r.status === "現行"), old: rs.filter((r) => r.status !== "現行"),
    gaps: x.gaps.map((id) => gaps.find((g) => g.id === id)!).filter(Boolean),
    updated: dates[dates.length - 1] ?? "",
  }
})
/** 設計的分類，側邊選單照這個順序分組。 */
export const DESIGN_CATS = ["產品", "需求", "畫面", "工作流程"]
/** 不屬於任何設計的成品：專案進度、Sheets、交付狀態。 */
export const progressReports = DFILE.progress.map((id) => reports.find((r) => r.id === id)!).filter(Boolean)

/** 一張圖、一份報告或一張待畫的圖在哪個設計。找不到時是 undefined。 */
export function designOf(key: string): Design | undefined {
  const k = key.toLowerCase()
  return designs.find((x) => x.topics.some((t) => t.id === k || t.diagrams.some((d) => d.id === k)) || [...x.current, ...x.old].some((r) => r.id === key) || x.gaps.some((g) => g.id === key))
}

export const diagramTypes = [
  ["脈絡圖", "系統的邊界在哪、外面有誰、交換什麼", "講步驟或先後"],
  ["範圍圖、路線圖", "現在做、之後做、不做；先後順序", "講規則或例外"],
  ["關係圖", "有哪些角色與資料，彼此一對多或多對多", "講時間或流程"],
  ["矩陣", "同一件事在幾種情況下的差別", "講先後順序"],
  ["狀態圖", "一件東西有哪些狀態、什麼事件讓它前進或退回", "講誰做事"],
  ["時間軸", "事件發生的先後與期間的重疊", "講判斷條件"],
  ["使用者旅程", "一個人從頭到尾每一步的經驗與接觸點", "講系統內部怎麼處理"],
  ["服務藍圖", "使用者看得到與看不到的（後台、系統外）怎麼銜接", "只有一個角色時"],
  ["決策樹", "遇到某情況時怎麼判斷，結果是什麼", "講全貌"],
  ["泳道圖", "多個角色之間的交接：誰在哪一步做什麼、交給誰", "只有一個角色時"],
  ["流程圖", "一個角色或系統依序經過哪些關卡", "多角色交接（用泳道圖）"],
]
