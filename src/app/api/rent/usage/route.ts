import { NextRequest } from 'next/server';
import { parseUsage } from '@/lib/front-usage/events';
import { recordFrontUsage } from '@/lib/front-usage/record';
import { jsonError, readJson } from '@/lib/http';

// 前台的匿名使用紀錄（#824，ADR-0109 決議 5）。免登入，只收四種事件，不讀 cookie 與 IP。
// 超過上限或寫入失敗時也回 204：瀏覽器不需要知道，也不重送。
export async function POST(request: NextRequest) {
  const input = parseUsage(await readJson(request));
  if (!input) return jsonError(400, '使用紀錄的格式不對');
  await recordFrontUsage(input);
  return new Response(null, { status: 204 });
}
