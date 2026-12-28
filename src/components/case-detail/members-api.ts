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

/**
 * 填寫或修改主辦組織替承租人、共同承租人填的姓名。打 PATCH /api/cases/[id]/members/[memberId]，本文只有 name（`case_member.manage`）。
 * 只改這件案件這一列成員上的姓名：對方的 Email、帳號名稱與合約上記載的姓名都不變。
 */
export async function setMemberName(caseId: string, memberId: string, name: string, fetcher: typeof fetch = fetch): Promise<MemberAddResult> {
  try {
    const response = await fetcher(`/api/cases/${encodeURIComponent(caseId)}/members/${encodeURIComponent(memberId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim() }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) return { ok: false, message: body.error ?? '儲存失敗，請再試一次' };
    return { ok: true, message: '已儲存姓名' };
  } catch {
    return { ok: false, message: '網路連線失敗，請檢查連線後再試' };
  }
}

/**
 * 更正承租人或共同承租人的 Email（#1051）。打既有的 PATCH /api/cases/[id]/members/[memberId]（`case_member.manage`）。
 * 舊成員列關閉，舊 Email 立即失效；轉租案件的附件二連結同一個交易作廢，並交付給新的收件人（#1053）。
 */
export async function correctMemberEmail(caseId: string, memberId: string, email: string, fetcher: typeof fetch = fetch): Promise<MemberAddResult> {
  try {
    const response = await fetcher(`/api/cases/${encodeURIComponent(caseId)}/members/${encodeURIComponent(memberId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim() }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) return { ok: false, message: body.error ?? '更正失敗，請再試一次' };
    return { ok: true, message: '已更正 Email' };
  } catch {
    return { ok: false, message: '網路連線失敗，請檢查連線後再試' };
  }
}
