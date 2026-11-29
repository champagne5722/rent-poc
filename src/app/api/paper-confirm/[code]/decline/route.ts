import type { NextRequest } from 'next/server';
import { handleAnswer } from '@/lib/paper-signing/answer-handler';
import { signing } from '@/lib/signing-module';

type Ctx = { params: Promise<{ code: string }> };

// 對方否認（MIL-248）。本文 { noticeVersion, reason? }。任何一位對方否認，就送拒簽事件給簽署模組。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  return handleAnswer(request, code, 'declined', (input) => signing.ingestDirectEvent(input));
}
