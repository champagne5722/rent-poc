// 設計頁：一個設計就是一篇長報告。段落照設計的結構排：重點、圖冊的每個主題（含圖）、相關報告、還沒畫的圖、舊版參考。
// 版型照共用 skill html-effectiveness 的長報告，元件用範本的 class（card、item、table、badge、notes）。
import { atlasHref, reportHref, updates, type Design, type Diagram, type Report } from "@/data"
import { featuresForDiagram } from "@/pages/Features"
import { LiveEmbed, Reader } from "@/kit"

function Figure({ d }: { d: Diagram }) {
  return (
    <div className="card zoomable">
      <div className="card-head">{d.code}<span className="muted" style={{ fontWeight: 400, fontSize: 13, marginLeft: "auto" }}>點圖放大</span></div>
      <div className="card-body"><img src={d.img} alt={`${d.code}：${d.title}`} loading="lazy" style={{ width: "100%", display: "block", cursor: "zoom-in" }} /></div>
    </div>
  )
}

function DiagramBlock({ d }: { d: Diagram }) {
  const href = atlasHref(d.id)
  const fs = featuresForDiagram(d.code)
  return (
    <>
      <h3 id={d.id}>{d.title}</h3>
      <p>回答的問題：{d.question}。</p>
      <Figure d={d} />
      <ul className="notes">
        <li><b>定案：</b>{d.date}，圖冊分類{d.cat}，編號 {d.code}。</li>
        {fs.length > 0 && <li><b>支撐的功能：</b>{fs.map((f, i) => <span key={f.id}>{i > 0 && "、"}<a href={`#feature/${f.id}`}>{f.id} {f.name}</a></span>)}。</li>}
        {d.basis && <li><b>依據：</b>{d.basis}。</li>}
        {href && <li><b>正本：</b><a href={href} target="_blank" rel="noopener">在設計圖冊看這一段</a>。</li>}
      </ul>
    </>
  )
}

function ReportItem({ r }: { r: Report }) {
  const href = reportHref(r)
  return (
    <>
      <h3 id={`r-${r.id}`}>{r.title}</h3>
      <p>{r.about}。</p>
      <ul className="notes">
        <li><b>種類：</b>{r.kind}，最後更新 {r.date}。</li>
        {href && <li><b>全文：</b><a href={href} target="_blank" rel="noopener">打開這篇報告</a>，或在下面直接讀。</li>}
      </ul>
      {href && <details><summary>在這裡讀全文</summary><LiveEmbed href={href} label={`打開「${r.title}」`} /></details>}
    </>
  )
}

export function DesignPage({ x, focus }: { x: Design; focus?: string }) {
  const nDiagrams = x.topics.reduce((a, t) => a + t.diagrams.length, 0)
  const parts = [nDiagrams && `${nDiagrams} 張定案的圖`, x.current.length && `${x.current.length} 份現行的報告`, x.gaps.length && `${x.gaps.length} 張待畫的圖`].filter(Boolean)
  return (
    <Reader base={`design/${x.id}`} focus={focus}>
      <div className="eyebrow">設計・{x.cat}・最後更新 {x.updated}</div>
      <h1>{x.name}</h1>
      <p className="lede">這個設計回答：{x.question}。</p>
      <p>先讀「重點」的結論，再照順序看每一段；圖的正本在設計圖冊，報告可以在段落裡直接讀全文。</p>

      <h2 id="summary">重點</h2>
      <p>這個設計有 {parts.join("、") || "還沒有內容"}。{nDiagrams > 0 ? "每張圖的標題就是它的結論：" : x.current.length > 0 ? "還沒有定案的圖，先看現行的報告：" : ""}</p>
      {nDiagrams > 0 && <ul>{x.topics.flatMap((t) => t.diagrams).map((d) => <li key={d.id}><b>{d.code}：</b>{d.title}</li>)}</ul>}
      {nDiagrams === 0 && x.current.length > 0 && <ul>{x.current.map((r) => <li key={r.id}><b>{r.kind}：</b>{r.title}</li>)}</ul>}

      {x.topics.map((t) => (
        <section key={t.id}>
          <h2 id={t.id}>{t.title}</h2>
          {t.intro && <p>{t.intro}</p>}
          {t.diagrams.map((d) => <DiagramBlock key={d.id} d={d} />)}
        </section>
      ))}

      {x.current.length > 0 && (
        <section>
          <h2 id="reports">相關報告</h2>
          <p>和這個設計有關、目前仍有效的 {x.current.length} 份報告。</p>
          {x.current.map((r) => <ReportItem key={r.id} r={r} />)}
        </section>
      )}

      {x.gaps.length > 0 && (
        <section>
          <h2 id="gaps">還沒畫的圖</h2>
          <p>下面 {x.gaps.length} 張還沒畫。畫好先給你確認，定案後放進圖冊，就會出現在這一篇。</p>
          <div className="dt-frame"><table className="table">
            <thead><tr><th>編號</th><th>要畫的圖</th><th>要回答的問題</th><th>圖種</th></tr></thead>
            <tbody>{x.gaps.map((g, i) => <tr key={g.id}><td className="rid">{i + 1}</td><td className="nowrap">{g.name}</td><td>{g.question}</td><td className="nowrap">{g.type}</td></tr>)}</tbody>
          </table></div>
        </section>
      )}

      {x.old.length > 0 && (
        <section>
          <h2 id="old">舊版參考</h2>
          <p>下面 {x.old.length} 份是 2026-12-12 以前的版本，可能和之後的決定不一致，以上面的圖與決策紀錄為準。</p>
          <div className="dt-frame"><table className="table">
            <thead><tr><th>編號</th><th>報告</th><th>說明</th><th>日期</th></tr></thead>
            <tbody>{x.old.map((r, i) => { const h = reportHref(r); return <tr key={r.id} id={`r-${r.id}`}><td className="rid">{i + 1}</td><td>{h ? <a href={h} target="_blank" rel="noopener">{r.title}</a> : r.title}</td><td>{r.about}</td><td className="nowrap">{r.date}</td></tr> })}</tbody>
          </table></div>
        </section>
      )}

      <footer>資料來源：圖與主題來自設計圖冊（docs/design-atlas），歸類看 docs/km/src/designs.json，建置時讀取。圖冊最近更新 {updates[0]?.date ?? ""}。</footer>
    </Reader>
  )
}
