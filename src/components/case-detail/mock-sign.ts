// 「模擬目前的簽署人簽署」的請求（#969）。只在模擬簽署服務商的環境出現，打既有的
// POST /api/cases/[id]/documents/[documentId]/advance：每次推進一位簽署人，最後一位簽完時 API 自己補完成事件。

export interface MockSignResult {
  ok: boolean;
  /** 給使用者看的回饋，成功與失敗都有。 */
  message: string;
}

export async function mockSign(caseId: string, documentId: string, fetcher: typeof fetch = fetch): Promise<MockSignResult> {
  try {
    const response = await fetcher(`/api/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(documentId)}/advance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'signed' }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string; data?: { status?: string } };
    if (!response.ok) return { ok: false, message: body.error ?? '模擬簽署失敗，請再試一次' };
    return { ok: true, message: body.data?.status === 'completed' ? '已模擬簽署，這份文件的簽署已完成' : '已模擬簽署，換下一位簽署人' };
  } catch {
    return { ok: false, message: '網路連線失敗，請檢查連線後再試' };
  }
}
