import { designSystemAccess } from '@/lib/design-system/load';
import { sampleContractPdf } from '@/lib/design-system/sample-contract';
import { jsonError } from '@/lib/http';
import { Unauthenticated } from '@/lib/request-context';

// 展示站簽名框編輯器的示範合約 PDF（#1536）。和展示站的頁面一樣只開給平台營運者：沒登入 401，其他身分 403。
// 內容是假資料，不讀資料庫。
// ?content=long 是資料很長的版本。
export async function GET(request: Request): Promise<Response> {
  try {
    if ((await designSystemAccess()) !== 'ok') return jsonError(403, '只有平台營運者能開啟示範合約');
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  return new Response(Buffer.from(await sampleContractPdf({ long: new URL(request.url).searchParams.get('content') === 'long' })), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline; filename="sample-contract.pdf"',
      'Cache-Control': 'no-store',
    },
  });
}
