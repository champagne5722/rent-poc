import atlas from "./generated/atlas.json"
import links from "./generated/links.json"
import placement from "./placement.json"

export type Section = { id: string; no: number; name: string; question: string; types: string; icon: string }
export type Page = {
  id: string          // route id, e.g. d-24 or gap-ctx
  code?: string       // D-24
  cat?: string        // 圖冊的分類：需求或工作流程
  section: string
  type: string
  name: string        // 這張圖是什麼
  intro: string       // 一兩句簡介
  title: string       // 結論句
  question: string
  status: "定案" | "待畫"
  date?: string
  basis?: string
  img?: string
}

export const sections: Section[] = [
  { id: "s1", no: 1, name: "全貌與定位", question: "我們做什麼、不做什麼，接下來的順序", types: "脈絡圖、範圍圖、路線圖", icon: "Compass" },
  { id: "s2", no: 2, name: "誰與擁有什麼", question: "誰擁有資產、誰登入操作、彼此怎麼連", types: "關係圖", icon: "Network" },
  { id: "s3", no: 3, name: "業務與案件", question: "有哪些出租方式、各成立哪些案件、案件怎麼走完", types: "矩陣、狀態圖、時間軸", icon: "Layers" },
  { id: "s4", no: 4, name: "使用者怎麼走", question: "承租人、屋主、業者每一步面對誰、在哪裡發生", types: "使用者旅程、服務藍圖", icon: "Route" },
  { id: "s5", no: 5, name: "規則與判斷", question: "遇到某種情況時，系統怎麼判斷、由誰處理", types: "決策樹", icon: "GitFork" },
  { id: "s6", no: 6, name: "我們怎麼協作", question: "需求怎麼變成上線、我何時停下找你、怎麼證明做完", types: "泳道圖、流程圖", icon: "Workflow" },
]


/** 發佈時帶入的成品網址（links.local.json）。本機預覽時是空的，頁面改用文字說明。 */
export type Links = { atlas?: string; progress?: string; sheet?: string; reports?: Record<string, string> }
export const LINKS = links as Links
/** 圖冊某一段的網址；沒有帶入網址時是 undefined。 */
export const atlasHref = (anchor: string) => (LINKS.atlas ? `${LINKS.atlas}#${anchor}` : undefined)

type AtlasRow = { id: string; cat: string; title: string; question: string; date: string; basis: string }
const A = atlas as { diagrams: AtlasRow[]; topics: { id: string; title: string; group: string }[]; updates: { date: string; text: string; codes: string[] }[]; adrs: { no: string; file: string; title: string; status: string }[] }
const P = placement as unknown as Record<string, [string, string]>

/** 圖冊頁面的主題（長報告的每一段），給搜尋與總覽用。 */
export const topics = A.topics
/** docs/adr 的全部決策紀錄。 */
export const adrs = A.adrs

// 圖的名稱、問題、日期、依據全部來自圖冊的目錄，知識庫只決定放在哪一區、算哪一種圖（placement.json）。
const fromAtlas: Page[] = A.diagrams.map((r) => ({
  id: r.id.toLowerCase(),
  code: r.id,
  cat: r.cat,
  section: P[r.id][0],
  name: r.title,
  intro: `回答：${r.question}。`,
  type: P[r.id][1],
  title: r.title,
  question: r.question,
  status: "定案",
  date: r.date,
  basis: r.basis,
  img: `img/${r.id.toLowerCase()}.png`,
}))

const gaps: Page[] = [
  { id: "gap-context", section: "s1", type: "脈絡圖", name: "系統脈絡圖", intro: "平台與點點簽、承租人、業者之間交換什麼。還沒畫。", title: "系統脈絡圖", question: "平台與點點簽、承租人、業者之間交換什麼", status: "待畫" },
  { id: "gap-case-states", section: "s3", type: "狀態圖", name: "案件狀態圖", intro: "每種案件有哪些狀態、什麼事件讓它前進或退回。還沒畫。", title: "案件狀態圖", question: "每種案件有哪些狀態、什麼事件讓它前進或退回", status: "待畫" },
  { id: "gap-owner-journey", section: "s4", type: "使用者旅程", name: "屋主的旅程", intro: "陳太太從登錄物件到收租，每一步面對誰。還沒畫。", title: "屋主的旅程", question: "陳太太從登錄物件到收租，每一步面對誰", status: "待畫" },
  { id: "gap-blueprint", section: "s4", type: "服務藍圖", name: "業者的服務藍圖", intro: "前台、後台、系統外三層怎麼銜接。還沒畫。", title: "業者的服務藍圖", question: "前台、後台、系統外三層怎麼銜接", status: "待畫" },
  { id: "gap-listing", section: "s5", type: "決策樹", name: "誰能刊登", intro: "哪一方在什麼條件下能刊登租屋。還沒畫。", title: "誰能刊登", question: "哪一方在什麼條件下能刊登租屋", status: "待畫" },
  { id: "gap-repair", section: "s5", type: "決策樹", name: "報修送給誰", intro: "小林報修時，由哪一方收到並處理。還沒畫。", title: "報修送給誰", question: "小林報修時，由哪一方收到並處理", status: "待畫" },
  { id: "gap-signing", section: "s5", type: "泳道圖", name: "簽章順序", intro: "每種契約由誰送簽、誰依序簽章。還沒畫。", title: "簽章順序", question: "每種契約由誰送簽、誰依序簽章", status: "待畫" },
]

const order = (p: Page) => (p.code ? parseInt(p.code.slice(2)) : 999)
export const pages: Page[] = [...fromAtlas, ...gaps].sort((a, b) => order(a) - order(b))

/** 圖冊更新紀錄最新的幾筆，直接讀 README。 */
export const updates = A.updates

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
