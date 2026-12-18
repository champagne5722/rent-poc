// 建置前執行：從設計圖冊（docs/design-atlas）產生知識庫要用的資料，知識庫自己不存圖的副本。
// 產出（都不進版本控管）：
// - src/generated/atlas.json：目錄的每張圖、頁面的主題標題、最近的更新紀錄，以及 docs/adr 的決策紀錄清單
// - src/generated/links.json：成品網址（從 links.local.json 複製；沒有就是空的）
// - public/img/d-xx.png：圖冊的匯出檔
// - src/generated/long-report.css：共用 skill html-effectiveness 的長報告樣式（知識庫的介面與長報告同一套）
// 檢查：目錄的每張圖都要出現在圖冊頁面、有匯出檔；圖冊的每個主題、每份報告、每張待畫的圖都要歸到 src/designs.json 的一個設計；
// 帶入網址時，報告清單的每個標題都要查得到網址。少一個就失敗。
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const km = join(here, "..")
const atlasDir = join(km, "..", "design-atlas")
const readme = readFileSync(join(atlasDir, "README.md"), "utf8")
const page = readFileSync(join(atlasDir, "index.html"), "utf8")
const designs = JSON.parse(readFileSync(join(km, "src", "designs.json"), "utf8"))
const reports = JSON.parse(readFileSync(join(km, "src", "reports.json"), "utf8")).reports

// 長報告的樣式：照順序找共用 skill 的位置，找不到就失敗（不在 repo 留複本）。
const home = process.env.HOME ?? ""
const skillDirs = [process.env.HTML_EFFECTIVENESS_DIR, join(home, ".claude", "skills", "html-effectiveness"), join(km, "..", "..", "..", "pm-agent-playbook", "global", "skills", "html-effectiveness")].filter(Boolean)
const skillDir = skillDirs.find((d) => existsSync(join(d, "templates", "long-report.css")))
if (!skillDir) { console.error(`找不到長報告樣式 long-report.css，查過：\n- ${skillDirs.join("\n- ")}\n用環境變數 HTML_EFFECTIVENESS_DIR 指定 html-effectiveness 的位置。`); process.exit(1) }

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

// 頁面的主題（h2）與每張圖（h3）的錨點。每張圖記下它在哪個主題底下，主題記下標題後的第一段說明。
const topics = []
const topicOf = {}
let group = ""
let current = ""
for (const m of page.matchAll(/<h([23]) id="([^"]+)"([^>]*)>([^<]+)<\/h\1>(?:\s*<p>([\s\S]*?)<\/p>)?/g)) {
  const g = m[3].match(/data-group="([^"]+)"/)
  if (g) group = g[1]
  if (m[1] === "2") {
    current = m[2]
    if (!["summary", "toc", "log", "next"].includes(m[2])) topics.push({ id: m[2], title: m[4].trim(), group, intro: (m[5] ?? "").replace(/<[^>]+>/g, "").trim() })
  } else topicOf[m[2].toUpperCase()] = current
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
  d.topic = topicOf[d.id]
  if (!page.includes(`id="${d.id.toLowerCase()}"`)) errors.push(`${d.id} 不在圖冊頁面 index.html`)
  if (!existsSync(join(km, "..", "..", `${d.src}.png`))) errors.push(`${d.id} 找不到匯出檔 ${d.src}.png`)
}
// 每個主題、報告、待畫的圖都要歸到剛好一個設計。
const count = (key, id) => designs.designs.filter((x) => x[key].includes(id)).length
for (const t of topics) if (count("atlas", t.id) !== 1) errors.push(`圖冊的主題「${t.title}」（${t.id}）歸到 ${count("atlas", t.id)} 個設計，必須剛好 1 個`)
for (const r of reports) if (count("reports", r.id) + (designs.progress.includes(r.id) ? 1 : 0) !== 1) errors.push(`報告「${r.title}」必須剛好歸到一個設計，或列在 progress`)
for (const x of designs.designs) for (const t of x.atlas) if (!topics.some((y) => y.id === t)) errors.push(`設計「${x.name}」的主題 ${t} 不在圖冊頁面`)

// 帶入成品網址時，報告清單的每個標題都要查得到網址。
const local = join(km, "links.local.json")
const links = existsSync(local) ? JSON.parse(readFileSync(local, "utf8")) : null
if (links) {
  for (const r of reports) if (!links.reports?.[r.title]) errors.push(`報告「${r.title}」在 links.local.json 查不到網址`)
  if (!links.atlas) errors.push("links.local.json 沒有圖冊的網址（atlas）")
}
if (errors.length) { console.error(`知識庫和圖冊對不上：\n- ${errors.join("\n- ")}`); process.exit(1) }

mkdirSync(join(km, "src", "generated"), { recursive: true })
mkdirSync(join(km, "public", "img"), { recursive: true })
for (const d of diagrams) copyFileSync(join(km, "..", "..", `${d.src}.png`), join(km, "public", "img", `${d.id.toLowerCase()}.png`))
copyFileSync(join(skillDir, "templates", "long-report.css"), join(km, "src", "generated", "long-report.css"))
writeFileSync(join(km, "src", "generated", "atlas.json"), JSON.stringify({ diagrams, topics, updates, adrs }, null, 1))
writeFileSync(join(km, "src", "generated", "links.json"), links ? JSON.stringify(links) : "{}")
console.log(`知識庫：${diagrams.length} 張圖、${topics.length} 個主題、${updates.length} 筆更新、${adrs.length} 份決策紀錄，成品網址${links ? "已帶入" : "沒有帶入（只供本機預覽）"}`)
