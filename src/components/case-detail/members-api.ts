// 加入共同承租人的請求（#966）。打既有的 POST /api/cases/[id]/members；權限（case_member.manage）與欄位檢查都在 API，
// 這裡只送出並把結果換成給使用者看的一句話。

export interface MemberAddResult {
  ok: boolean;
  message: string;
}

export async function addCoLessee(caseId: string, input: { name: string; email: string }, fetcher: typeof fetch = fetch): Promise<MemberAddResult> {
  try {
    const response = await fetcher(`/api/cases/${encodeURIComponent(caseId)}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: input.name.trim(), email: input.email.trim() }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) return { ok: false, message: body.error ?? '加入失敗，請再試一次' };
    return { ok: true, message: '已加入共同承租人' };
  } catch {
    return { ok: false, message: '網路連線失敗，請檢查連線後再試' };
  }
}
