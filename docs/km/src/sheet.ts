// 即時讀 Sheets「rent-poc 專案管理」（只讀）。專案進度、需求追溯與總覽共用。
import { useEffect, useState } from "react"

import { LINKS } from "@/data"

// 網址與識別碼在發佈時從 links.local.json 帶入，repo 不存。
export const PROGRESS_URL = LINKS.progress ?? ""
const SHEET_ID = LINKS.sheet ?? ""

type Cell = string | number | null | { date: string }
type Rows = Record<string, Cell[]>
export type Feature = { id: string; goal: string; name: string; phase: string; status: string; note: string; updated: string }
export type Spec = { fid: string; name: string; url: string; done: number | null; total: number | null; progress: string; flag: string }

const txt = (c: Cell | undefined) => (c == null ? "" : typeof c === "object" ? c.date : String(c))
const num = (c: Cell | undefined) => (typeof c === "number" ? c : null)

function findCells(x: unknown): { sheet: string; rows: Rows }[] | null {
  if (!x || typeof x !== "object") return null
  const o = x as Record<string, unknown>
  if (Array.isArray(o.readCells)) return o.readCells as { sheet: string; rows: Rows }[]
  for (const v of Object.values(o)) { const r = findCells(v); if (r) return r }
  return null
}
function parsePayload(p: unknown): unknown {
  if (typeof p === "string") { try { return JSON.parse(p) } catch { return null } }
  if (p && typeof p === "object" && Array.isArray((p as { content?: unknown }).content)) {
    for (const c of (p as { content: { text?: string }[] }).content) { if (c.text) { try { return JSON.parse(c.text) } catch { /* 下一段 */ } } }
  }
  return p
}

export type State = { kind: "loading" } | { kind: "off"; msg: string } | { kind: "ok"; features: Feature[]; specs: Spec[]; at?: string }

declare global { interface Window { claude?: { use: (n: string) => Promise<any> } } }

export type SheetState = State
export function useSheet(): State {
  const [st, setSt] = useState<State>({ kind: "loading" })
  useEffect(() => {
    let stop: (() => void) | undefined
    let gone = false
    ;(async () => {
      const mcp = window.claude ? await window.claude.use("mcp") : null
      if (gone) return
      if (!SHEET_ID) { setSt({ kind: "off", msg: "這個版本沒有帶入 Sheets 的位置，只供本機預覽。" }); return }
      if (!mcp) { setSt({ kind: "off", msg: "這個檢視讀不到連接器。請從右上角開原本的儀表板。" }); return }
      const handle = (ev: any) => {
        if (ev?.type === "error") { setSt({ kind: "off", msg: `讀取 Sheets 失敗：${String(ev.error?.code ?? ev.error?.message ?? "未知原因")}` }); return }
        if (ev?.type !== "data") return
        const cells = findCells(parsePayload(ev.result?.payload))
        if (!cells) { setSt({ kind: "off", msg: "Sheets 的回應格式和預期不同，請從右上角開原本的儀表板。" }); return }
        const f = cells.find((c) => c.sheet === "功能")?.rows ?? {}
        const s = cells.find((c) => c.sheet === "規格")?.rows ?? {}
        const features = Object.entries(f).filter(([k]) => k !== "1").map(([, r]) => ({ id: txt(r[0]), goal: txt(r[1]), name: txt(r[2]), phase: txt(r[3]), status: txt(r[4]), note: txt(r[5]), updated: txt(r[6]) })).filter((x) => x.id)
        const specs = Object.entries(s).filter(([k]) => k !== "1").map(([, r]) => ({ fid: txt(r[0]), name: txt(r[1]), url: txt(r[2]), done: num(r[3]), total: num(r[4]), progress: txt(r[5]), flag: txt(r[6]) })).filter((x) => x.fid)
        setSt({ kind: "ok", features, specs, at: ev.result?.cache?.storedAt })
      }
      try {
        const w = mcp.watchTool("Claude Docs", "read", { ref: { object: "project", id: SHEET_ID } }, handle)
        stop = typeof w === "function" ? w : w?.unsubscribe ? () => w.unsubscribe() : undefined
      } catch (e) { setSt({ kind: "off", msg: `讀取 Sheets 失敗：${String((e as Error).message ?? e)}` }) }
    })()
    return () => { gone = true; stop?.() }
  }, [])

  return st
}

