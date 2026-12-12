import { NextRequest } from 'next/server';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { parseInquiryInput } from '@/lib/inquiries';
import { submitInquiry } from '@/lib/inquiries/submit';

type Ctx = { params: Promise<{ id: string }> };

// 前台送出詢問（#761）。免登入。租屋不存在、已下架、格式錯誤，回應逐位元相同（ADR-0028）。
// 重複送出（同一個 Email 對同一筆租屋 24 小時內）回應與第一次相同。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const parsed = parseInquiryInput(await readJson(request));
  if (!parsed.ok) return jsonError(400, parsed.error);
  const sent = await submitInquiry(id, parsed.value);
  return sent ? jsonOk({ data: { sent: true } }, { status: 201 }) : jsonError(404, '租屋不存在');
}
