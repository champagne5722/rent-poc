// 建置前執行：從設計圖冊（docs/design-atlas）產生知識庫要用的資料，知識庫自己不存圖的副本。
// 產出（都不進版本控管）：
// - src/generated/atlas.json：目錄的每張圖、頁面的主題標題、最近的更新紀錄，以及 docs/adr 的決策紀錄清單
// - src/generated/links.json：成品網址（從 links.local.json 複製；沒有就是空的）
// - public/img/d-xx.png：圖冊的匯出檔
// 檢查：目錄的每個編號都要在 src/placement.json 分區、出現在圖冊頁面、有匯出檔；帶入網址時，報告清單的每個標題都要查得到網址。少一個就失敗。
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const km = join(here, "..")
const atlasDir = join(km, "..", "design-atlas")
const readme = readFileSync(join(atlasDir, "README.md"), "utf8")
const page = readFileSync(join(atlasDir, "index.html"), "utf8")
const placement = JSON.parse(readFileSync(join(km, "src", "placement.json"), "utf8"))

const section = (name) => {
  const start = readme.indexOf(`\n## ${name}`)
  if (start < 0) throw new Error(`圖冊 README 找不到「${name}」段`)
  const rest = readme.slice(start + 1)
  const end = rest.indexOf("\n## ", 3)
  return end < 0 ? rest : rest.slice(0, end)
}

// 目錄：| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |
const cells = (line) => line.split("|").slice(1, -1).map((c) => c.trim())
const diagrams = section("目錄").split("\n").filter((l) => /^\| D-\d+ /.test(l)).map((l) => {
  const [id, cat, title, question, status, src, basis] = cells(l)
  return { id, cat, title, question, date: (status.match(/\d{4}-\d{2}-\d{2}/) ?? [""])[0], src: src.replace(/`/g, ""), basis: basis.replace(/`/g, "") }
})
if (diagrams.length === 0) throw new Error("圖冊 README 的目錄讀不到任何一張圖")

// 頁面的主題（h2）與每張圖（h3）的錨點，搜尋與跳轉用。
const topics = []
let group = ""
for (const m of page.matchAll(/<h([23]) id="([^"]+)"([^>]*)>([^<]+)<\/h\1>/g)) {
  const g = m[3].match(/data-group="([^"]+)"/)
  if (g) group = g[1]
  if (m[1] === "2" && !["summary", "toc", "log"].includes(m[2])) topics.push({ id: m[2], title: m[4].trim(), group })
}

// 更新紀錄：最新的 6 筆，只取第一層的項目。
const updates = section("更新紀錄").split("\n").filter((l) => /^- \d{4}-\d{2}-\d{2}：/.test(l)).map((l) => {
  const date = l.slice(2, 12)
  const text = l.slice(13)
  return { date, text, codes: Array.from(new Set(text.match(/D-\d+/g) ?? [])) }
}).reverse().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6)

// 決策紀錄：編號、標題、狀態，給搜尋用。
const adrDir = join(km, "..", "adr")
const adrs = readdirSync(adrDir).filter((f) => /^\d{4}-.*\.md$/.test(f)).map((file) => {
  const text = readFileSync(join(adrDir, file), "utf8")
  return { no: file.slice(0, 4), file, title: (text.match(/^# (.+)$/m) ?? ["", file])[1].trim(), status: (text.match(/^status:\s*(.+)$/m) ?? ["", ""])[1].trim() }
})

const errors = []
for (const d of diagrams) {
  if (!placement[d.id]) errors.push(`${d.id} 還沒在 src/placement.json 分區`)
  if (!page.includes(`id="${d.id.toLowerCase()}"`)) errors.push(`${d.id} 不在圖冊頁面 index.html`)
  if (!existsSync(join(km, "..", "..", `${d.src}.png`))) errors.push(`${d.id} 找不到匯出檔 ${d.src}.png`)
}
// 帶入成品網址時，報告清單的每個標題都要查得到網址。
const local = join(km, "links.local.json")
const links = existsSync(local) ? JSON.parse(readFileSync(local, "utf8")) : null
if (links) {
  for (const r of JSON.parse(readFileSync(join(km, "src", "reports.json"), "utf8")).reports) if (!links.reports?.[r.title]) errors.push(`報告「${r.title}」在 links.local.json 查不到網址`)
  if (!links.atlas) errors.push("links.local.json 沒有圖冊的網址（atlas）")
}
if (errors.length) { console.error(`知識庫和圖冊對不上：\n- ${errors.join("\n- ")}`); process.exit(1) }

mkdirSync(join(km, "src", "generated"), { recursive: true })
mkdirSync(join(km, "public", "img"), { recursive: true })
for (const d of diagrams) copyFileSync(join(km, "..", "..", `${d.src}.png`), join(km, "public", "img", `${d.id.toLowerCase()}.png`))
writeFileSync(join(km, "src", "generated", "atlas.json"), JSON.stringify({ diagrams, topics, updates, adrs }, null, 1))
writeFileSync(join(km, "src", "generated", "links.json"), links ? JSON.stringify(links) : "{}")
console.log(`知識庫：${diagrams.length} 張圖、${topics.length} 個主題、${updates.length} 筆更新、${adrs.length} 份決策紀錄，成品網址${links ? "已帶入" : "沒有帶入（只供本機預覽）"}`)
