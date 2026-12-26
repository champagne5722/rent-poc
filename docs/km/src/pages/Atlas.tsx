// 設計圖冊頁：定案的圖照編號列出，加上全貌圖、圖和想法不同時怎麼辦，以及全部的更新紀錄。
// 每張圖的內容在它所在的設計頁，這裡只連過去。內容都由 scripts/sync.mjs 從 docs/design-atlas 讀取。
import { designOf, diagrams, nextSteps, overview, updates } from "@/data"
import { Reader } from "@/kit"

const CATS = [
  { id: "req", name: "需求", about: "產品要做什麼" },
  { id: "flow", name: "工作流程", about: "主控怎麼工作，怎麼向你證明" },
].map((c) => ({ ...c, items: diagrams.filter((d) => d.cat === c.name) }))

export function AtlasPage({ focus }: { focus?: string }) {
  return (
    <Reader base="atlas" focus={focus}>
      <div className="eyebrow">設計圖冊・最近更新 {updates[0]?.date ?? ""}</div>
      <h1>設計圖冊</h1>
      <p className="lede">這一頁列出目前有效的架構圖與流程圖，只放你確認過、已定案的圖。</p>
      <p>先看全貌圖找到主題，再從目錄點進那張圖；圖的說明與依據在它所在的設計。</p>

      <h2 id="summary">重點</h2>
      <p>目前有 {diagrams.length} 張定案的圖，分成兩類。</p>
      <ul>{CATS.map((c) => <li key={c.id}><b>{c.name}（{c.items.length} 張）：</b>{c.about}。</li>)}</ul>
      <p>設計有更新時，同一個編號的圖直接換成新版，不另外留舊圖。草案不放這裡。</p>
      <div className="card">
        <div className="card-head">全貌：每一類、每個主題各有哪些圖</div>
        <div className="card-body overflow-x-auto [&_.dg]:min-w-[560px]!" dangerouslySetInnerHTML={{ __html: overview }} />
      </div>

      <h2 id="toc">目錄</h2>
      <p>照編號排，點標題打開那張圖。</p>
      {CATS.map((c) => (
        <section key={c.id}>
          <h3 id={c.id}>{c.name}：{c.about}</h3>
          <div className="dt-frame"><table className="table">
            <thead><tr><th>編號</th><th>圖</th><th className="hidden sm:table-cell">所在的設計</th><th>定案日</th></tr></thead>
            <tbody>{c.items.map((d) => {
              const x = designOf(d.id)
              return <tr key={d.id}><td className="nowrap">{d.code}</td><td>{x ? <a href={`#design/${x.id}/${d.id}`}>{d.title}</a> : d.title}</td><td className="nowrap hidden sm:table-cell">{x?.name ?? "—"}</td><td className="nowrap">{d.date}</td></tr>
            })}</tbody>
          </table></div>
        </section>
      ))}

      <h2 id="next">圖和你的想法不同時</h2>
      <div className="item-group tight">
        {nextSteps.map((n) => <div key={n.title} className="item outline"><div className="item-content"><div className="item-title">{n.title}</div><p className="item-description">{n.text}</p></div></div>)}
      </div>

      <h2 id="log">更新紀錄</h2>
      <p>每次換圖、加圖或拿下圖都記一筆，新的在前，共 {updates.length} 筆。</p>
      <ul className="log">{updates.map((u, i) => <li key={i}><time>{u.date}</time>{u.text}</li>)}</ul>

      <footer>資料來源：圖的來源檔（docs/design-atlas），建置時讀取。</footer>
    </Reader>
  )
}
