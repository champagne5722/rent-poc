// 草稿欄位「碰過」的集合（#1281）。欄位旁的錯誤只給碰過的欄位：離開欄位時加入，重新輸入時先收掉，
// 所以打字途中不會冒出新的錯誤，離開欄位後才顯示。純函式；沒有變動時回傳同一份集合，狀態不重繪。

export function touchedAfterBlur(touched: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return touched.has(id) ? touched : new Set(touched).add(id);
}

export function touchedAfterEdit(touched: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!touched.has(id)) return touched;
  const next = new Set(touched);
  next.delete(id);
  return next;
}
