import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { getInquiry, isManualStatus, setInquiryStatus } from '@/lib/inquiries';
import { inOrgTx, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

const inquiryNotFound = () => jsonError(404, '詢問不存在');

// 詢問的詳情與狀態（#761）。格式錯誤、別的組織的、不存在，回應逐位元相同。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return inquiryNotFound();
  return inOrgTx(async (tx) => {
    await authorize(tx, 'property.read', { type: 'org' });
    const inquiry = await getInquiry(tx, id);
    return inquiry ? jsonOk({ data: inquiry }) : inquiryNotFound();
  });
}

// 刊登者標記已聯絡或已結束。已擬約的詢問不改。
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return inquiryNotFound();
  const body = (await readJson(request)) as { status?: unknown } | undefined;
  return inOrgTx(async (tx) => {
    await authorize(tx, 'property.manage', { type: 'org' });
    const inquiry = await getInquiry(tx, id);
    if (!inquiry) return inquiryNotFound();
    if (!isManualStatus(body?.status)) return jsonError(400, '狀態只能改成已聯絡或已結束');
    if (inquiry.status === 'drafted') return jsonError(409, '已擬約的詢問不能改狀態', 'inquiry_drafted');
    await setInquiryStatus(tx, id, body.status);
    return jsonOk({ data: { id, status: body.status } });
  });
}
