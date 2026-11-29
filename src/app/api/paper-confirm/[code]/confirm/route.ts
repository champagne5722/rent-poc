import type { NextRequest } from 'next/server';
import { handleAnswer } from '@/lib/paper-signing/answer-handler';
import { signing } from '@/lib/signing-module';

type Ctx = { params: Promise<{ code: string }> };

// 對方確認（MIL-248）。本文 { noticeVersion, statementVersion }：對方讀過的告知版本與確認文字的版本。
// 全部的對方席位都確認之後，才送完成事件給簽署模組。處理順序與回應見 handleAnswer。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  return handleAnswer(request, code, 'confirmed', (input) => signing.ingestDirectEvent(input));
}
