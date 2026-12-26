// 總覽與參考頁。總覽也照長報告的寫法：頁首兩句帶路、重點、每段第一句是結論。
import { designOf, designs, diagramTypes, diagrams, progressReports, reportHref, reports, updates } from "@/data"
import { useSheet } from "@/sheet"
import { Reader } from "@/kit"

/** 總覽只列最近幾筆，全部的更新紀錄在設計圖冊頁。 */
const RECENT = 6

export function HomePage() {
  const st = useSheet()
  const p1 = st.kind === "ok" ? st.features.filter((f) => f.phase === "Phase 1") : []
  const nGaps = designs.reduce((a, x) => a + x.gaps.length, 0)
  const nCurrent = reports.filter((r) => r.status === "現行").length
  return (
    <Reader base="home">
      <div className="eyebrow">知識庫・總覽・圖冊最近更新 {updates[0]?.date ?? ""}</div>
      <h1>rent-poc 知識庫</h1>
      <p className="lede">要看某個設計，從這裡或左邊的選單進去：每個設計是一篇長報告，同一個設計的圖、報告與待畫的圖都整理在那一篇。</p>
      <p>要照編號找圖或看全部的更新紀錄，進<a href="#atlas">設計圖冊</a>。找特定的圖、需求或決策紀錄時，按 / 直接搜尋。</p>

      <h2 id="summary">重點</h2>
      <ul>
        <li><b>{designs.length} 個設計：</b>收了 {diagrams.length} 張定案的圖、{nCurrent} 份現行的報告，另有 {nGaps} 張待畫的圖。</li>
        <li><b>Phase 1 功能：</b>{st.kind === "ok" ? `完成 ${p1.filter((f) => f.status === "Done").length} / ${p1.length} 項，即時讀 Sheets。` : "這個版本讀不到 Sheets，在「需求」頁看說明。"}</li>
        <li><b>圖冊最近更新：</b>{updates[0] ? `${updates[0].date}，${updates[0].text}` : "沒有紀錄。"}</li>
      </ul>

      <h2 id="designs">設計</h2>
      <p>下面 {designs.length} 個設計照你會問的問題分，點了就是那一篇長報告。</p>
      <div className="item-group tight">
        {designs.map((x) => {
          const n = x.topics.reduce((a, t) => a + t.diagrams.length, 0)
          return (
            <a key={x.id} className="item outline" href={`#design/${x.id}`}>
              <div className="item-content">
                <div className="item-title">{x.name}</div>
                <p className="item-description">{x.question}</p>
              </div>
              <div className="item-actions">
                <span className="badge outline">{x.cat}</span>
                {n > 0 && <span className="badge secondary">{n} 張圖</span>}
                {x.current.length > 0 && <span className="badge secondary">{x.current.length} 份報告</span>}
                {x.gaps.length > 0 && <span className="badge look">{x.gaps.length} 張待畫</span>}
              </div>
            </a>
          )
        })}
      </div>

      <h2 id="progress">專案進度</h2>
      <p>進度不是設計，所以單獨放這裡；功能的完成狀況在<a href="#req">需求</a>頁。</p>
      <div className="item-group tight">
        {progressReports.map((r) => {
          const href = reportHref(r)
          const body = <div className="item-content"><div className="item-title">{r.title}</div><p className="item-description">{r.about}。最後更新 {r.date}。</p></div>
          return href
            ? <a key={r.id} className="item outline" href={href} target="_blank" rel="noopener">{body}</a>
            : <div key={r.id} className="item outline">{body}</div>
        })}
      </div>

      <h2 id="updates">圖冊最近更新</h2>
      <p>最新的 {Math.min(RECENT, updates.length)} 筆，點了跳到那張圖所在的設計；全部 {updates.length} 筆在<a href="#atlas/log">設計圖冊的更新紀錄</a>。</p>
      <div className="dt-frame"><table className="table">
        <thead><tr><th>日期</th><th>改了什麼</th><th>所在的設計</th></tr></thead>
        <tbody>{updates.slice(0, RECENT).map((u, i) => {
          const code = u.codes[0]?.toLowerCase()
          const x = code ? designOf(code) : undefined
          return <tr key={i}><td className="nowrap">{u.date}</td><td>{u.text}</td><td className="nowrap">{x && code ? <a href={`#design/${x.id}/${code}`}>{x.name}</a> : "—"}</td></tr>
        })}</tbody>
      </table></div>

      <footer>資料來源：圖的來源檔（docs/design-atlas）、docs/km/src/designs.json、reports.json，建置時讀取；功能進度即時讀 Sheets。</footer>
    </Reader>
  )
}

export function GuidePage() {
  return (
    <Reader base="guide">
      <div className="eyebrow">知識庫・參考</div>
      <h1>每種圖擅長什麼</h1>
      <p className="lede">先決定問題，再挑圖：一張圖只回答一類問題。</p>
      <p>畫新圖前先查這張表，確認要回答的問題落在哪一列。</p>
      <h2 id="types">圖種對照</h2>
      <p>下面 {diagramTypes.length} 種圖，各自擅長回答一類問題，最右欄是不要拿它來做的事。</p>
      <div className="dt-frame"><table className="table">
        <thead><tr><th>圖</th><th>擅長回答</th><th>不要拿來</th></tr></thead>
        <tbody>{diagramTypes.map(([a, b, c]) => <tr key={a}><td className="nowrap">{a}</td><td>{b}</td><td>{c}</td></tr>)}</tbody>
      </table></div>
      <footer>資料來源：docs/km/src/data.ts 的 diagramTypes。</footer>
    </Reader>
  )
}
