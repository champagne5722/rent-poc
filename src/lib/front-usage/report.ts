// 每週數字的計算（#824）。只有資料表的擁有者讀得到紀錄，所以由查詢指令用，不從應用程式呼叫。
// 一週從星期一開始，用台北時間。造訪算在它第一個事件的那一週。

export interface WeeklyUsage {
  week: string;
  visits: number;
  mapVisits: number;
  inquiries: number;
  /** 有送詢問的造訪，第一筆詢問之前平均點進幾間租屋 */
  opensBeforeFirstInquiry: number | null;
  openVisits: number;
  /** 點進租屋頁之後，有送出詢問的造訪 */
  openThenInquiryVisits: number;
  inquiryVisits: number;
  publishOk: number;
  publishBlocked: Record<string, number>;
}

/** 少於這個造訪數就不判讀（#818 成功的定義）。 */
export const MIN_VISITS = 100;

export const WEEKLY_USAGE_SQL = `
  WITH visits AS (
    SELECT visit_id,
           to_char(date_trunc('week', min(hour) AT TIME ZONE 'Asia/Taipei'), 'YYYY-MM-DD') AS week,
           bool_or(event = 'map_use') AS used_map,
           count(*) FILTER (WHERE event = 'inquiry_sent') AS inquiries,
           min(step) FILTER (WHERE event = 'inquiry_sent') AS first_inquiry,
           min(step) FILTER (WHERE event = 'listing_open') AS first_open,
           max(step) FILTER (WHERE event = 'inquiry_sent') AS last_inquiry,
           array_agg(step) FILTER (WHERE event = 'listing_open') AS opens
      FROM control.front_usage_events WHERE visit_id IS NOT NULL GROUP BY visit_id
  ), weekly AS (
    SELECT week,
           count(*)::int AS visits,
           (count(*) FILTER (WHERE used_map))::int AS map_visits,
           sum(inquiries)::int AS inquiries,
           (avg((SELECT count(*) FROM unnest(opens) o WHERE o < first_inquiry)) FILTER (WHERE first_inquiry IS NOT NULL))::float8 AS opens_before,
           (count(*) FILTER (WHERE first_open IS NOT NULL))::int AS open_visits,
           (count(*) FILTER (WHERE last_inquiry > first_open))::int AS open_then_inquiry,
           (count(*) FILTER (WHERE first_inquiry IS NOT NULL))::int AS inquiry_visits
      FROM visits GROUP BY week
  ), publish AS (
    SELECT week, jsonb_object_agg(detail, n) AS results
      FROM (SELECT to_char(date_trunc('week', hour AT TIME ZONE 'Asia/Taipei'), 'YYYY-MM-DD') AS week, detail, count(*)::int AS n
              FROM control.front_usage_events WHERE event = 'publish_result' GROUP BY 1, 2) p
     GROUP BY week
  )
  SELECT week, coalesce(visits, 0) AS visits, coalesce(map_visits, 0) AS map_visits, coalesce(inquiries, 0) AS inquiries, opens_before,
         coalesce(open_visits, 0) AS open_visits, coalesce(open_then_inquiry, 0) AS open_then_inquiry, coalesce(inquiry_visits, 0) AS inquiry_visits,
         coalesce(results, '{}'::jsonb) AS results
    FROM weekly FULL JOIN publish USING (week) ORDER BY week`;

interface Row {
  week: string;
  visits: number;
  map_visits: number;
  inquiries: number;
  opens_before: number | null;
  open_visits: number;
  open_then_inquiry: number;
  inquiry_visits: number;
  results: Record<string, number>;
}

export async function weeklyUsage(query: (sql: string) => Promise<{ rows: unknown[] }>): Promise<WeeklyUsage[]> {
  const { rows } = await query(WEEKLY_USAGE_SQL);
  return (rows as Row[]).map(({ results: { ok = 0, ...blocked }, ...r }) => ({
    week: r.week,
    visits: r.visits,
    mapVisits: r.map_visits,
    inquiries: r.inquiries,
    opensBeforeFirstInquiry: r.opens_before,
    openVisits: r.open_visits,
    openThenInquiryVisits: r.open_then_inquiry,
    inquiryVisits: r.inquiry_visits,
    publishOk: ok,
    publishBlocked: blocked,
  }));
}

const percent = (part: number, whole: number) => (whole === 0 ? '沒有資料' : `${((part / whole) * 100).toFixed(1)}%（${part}／${whole}）`);

/** 印給平台營運人員看的文字。 */
export function formatWeeklyUsage(weeks: readonly WeeklyUsage[]): string {
  if (weeks.length === 0) return '還沒有任何紀錄。';
  return weeks
    .map((w) => {
      const blocked = Object.entries(w.publishBlocked);
      const blockedTotal = blocked.reduce((sum, [, n]) => sum + n, 0);
      return [
        `${w.week} 起的一週${w.visits < MIN_VISITS ? `（造訪不到 ${MIN_VISITS} 次，先不判讀）` : ''}`,
        `  造訪數：${w.visits}`,
        `  每次造訪的詢問數：${w.visits === 0 ? '沒有資料' : (w.inquiries / w.visits).toFixed(2)}`,
        `  有操作地圖的造訪：${percent(w.mapVisits, w.visits)}`,
        `  第一筆詢問前點進的租屋頁數（平均）：${w.opensBeforeFirstInquiry === null ? '沒有資料' : w.opensBeforeFirstInquiry.toFixed(2)}`,
        `  點進租屋頁後送出詢問的造訪：${percent(w.openThenInquiryVisits, w.openVisits)}`,
        `  沒送詢問就離開的造訪：${percent(w.visits - w.inquiryVisits, w.visits)}`,
        `  發布成功：${percent(w.publishOk, w.publishOk + blockedTotal)}`,
        ...blocked.map(([reason, n]) => `    被擋下 ${reason}：${n}`),
      ].join('\n');
    })
    .join('\n\n');
}
