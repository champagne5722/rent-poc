// 篩選列：包一層 ReUI 的 Filters，統一中文字、觸發按鈕與比對方式。
// 每個列表頁只要給欄位定義（selectField／textField）與取值函式，就能得到同樣的篩選列。
import type { ReactNode } from "react"
import { ListFilter, Search } from "lucide-react"
import { Filters, type FilterField, type FilterQuery, type FilterRule, createFilterQuery, flattenFilterRules } from "@/components/reui/filters/filters"
import { createFilterRule } from "@/components/reui/filters/filters-query"
import { Button } from "@/components/ui/button"

export { createFilterQuery } from "@/components/reui/filters/filters"
export type { FilterQuery }

const LABELS = {
  addFilter: "篩選", searchFields: "搜尋欄位…", searchOperators: "搜尋條件…", searchOptions: "搜尋…", clearAll: "清除全部", clear: "清除", apply: "套用",
  back: "上一步", empty: "沒有結果", remove: "移除", duplicate: "複製", negate: "反轉條件", filtersLabel: "篩選", valuePlaceholder: "輸入文字…", selectPlaceholder: "選擇…",
  noValue: "未選", selectCondition: "選擇條件", incomplete: "條件未完成", fieldsLabel: "欄位", itemCount: (n: number) => `${n} 項`, resultsAnnouncement: (n: number) => `${n} 個結果`,
  where: "條件", and: "且", or: "或",
}
const OP_LABELS = { is_any_of: "是", is_none_of: "不是", contains: "包含", not_contains: "不包含" }

/** 單選／多選欄位：選完欄位直接勾值（defaultOperator 讓 ReUI 跳過選條件那一步）。 */
export function selectField(id: string, label: string, icon: ReactNode, options: { value: string; label: string; icon?: ReactNode; count?: number }[]): FilterField {
  return {
    id, label, icon, type: "select", defaultOperator: "is_any_of",
    operators: [{ value: "is_any_of", label: "是", arity: "many", inverse: "is_none_of" }, { value: "is_none_of", label: "不是", arity: "many", inverse: "is_any_of" }],
    options: options.map((o) => ({ value: o.value, label: o.label, icon: o.icon, description: o.count != null ? `${o.count} 筆` : undefined })),
  }
}
/** 預存視角用的預設篩選：某個 select 欄位「是」這些值。打開視角時會以篩選 chip 出現，使用者看得到也能改。 */
export function presetQuery(field: string, values: string[]): FilterQuery {
  return createFilterQuery([createFilterRule({ id: `preset-${field}`, path: [field], operator: "is_any_of", value: values })])
}
/** 文字欄位（名稱、編號的關鍵字）。 */
export function textField(id: string, label: string): FilterField {
  return {
    id, label, icon: <Search className="size-3.5" />, type: "text", defaultOperator: "contains",
    operators: [{ value: "contains", label: "包含", inverse: "not_contains" }, { value: "not_contains", label: "不包含", inverse: "contains" }],
  }
}

/** 依篩選條件判斷一筆資料。get 回傳欄位值：select 欄位回字串，text 欄位回要搜尋的整段文字。 */
export function matches(query: FilterQuery, get: (fieldId: string) => string): boolean {
  return flattenFilterRules(query).every((r: FilterRule) => {
    const v = get(r.path[0])
    if (r.operator === "contains" || r.operator === "not_contains") {
      const q = String(r.value ?? "").toLowerCase()
      if (!q) return true
      const hit = v.toLowerCase().includes(q)
      return r.operator === "not_contains" ? !hit : hit
    }
    const vals = Array.isArray(r.value) ? (r.value as string[]) : []
    if (!vals.length) return true
    const hit = vals.includes(v)
    return (r.operator === "is_none_of") !== !!r.negated ? !hit : hit
  })
}

export function FilterBar({ fields, query, onChange }: { fields: FilterField[]; query: FilterQuery; onChange: (q: FilterQuery) => void }) {
  return (
    <Filters fields={fields} query={query} onQueryChange={(q) => onChange(q)} labels={LABELS} operatorLabels={OP_LABELS} size="sm" showClear
      trigger={<Button variant="ghost" size="sm" className="text-muted-foreground"><ListFilter />篩選</Button>} />
  )
}
