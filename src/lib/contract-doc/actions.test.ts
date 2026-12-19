import { describe, expect, it } from 'vitest';
import { CONTRACT_STATUSES } from '../types';
import { docActionKeys, visibleDocActionKeys, WRITE_ACTION_KEYS, type DocActionKey } from './actions';

const base = { canWrite: true, mock: false, hasCurrentSigner: true, paper: false };
const keys = (status: Parameters<typeof docActionKeys>[0], over: Partial<typeof base> = {}) => docActionKeys(status, { ...base, ...over });

describe('docActionKeys：合約狀態與權限對照', () => {
  it('草稿：繼續編輯與預覽 PDF', () => {
    expect(keys('draft')).toEqual(['edit', 'preview_pdf']);
  });

  it('簽署中三態：撤回、重寄簽署通知、取得簽署連結與預覽 PDF', () => {
    for (const status of ['awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord'] as const) {
      expect(keys(status)).toEqual(['void', 'resend', 'sign_link', 'preview_pdf']);
    }
  });

  it('簽署中沒有目前簽署人或紙本簽署時，不出現重寄與簽署連結', () => {
    expect(keys('awaiting_tenant', { hasCurrentSigner: false })).toEqual(['void', 'preview_pdf']);
    expect(keys('awaiting_tenant', { paper: true })).toEqual(['void', 'preview_pdf']);
  });

  it('示範（mock）簽署模式不隱藏重寄與簽署連結：示範站與正式站同一套畫面（#944）', () => {
    expect(keys('awaiting_tenant', { mock: true })).toEqual(['void', 'resend', 'sign_link', 'preview_pdf']);
  });

  it('文件頁接上重寄與簽署連結，位置在預覽 PDF 之前', () => {
    expect(visibleDocActionKeys('awaiting_landlord', base)).toEqual(['void', 'resend', 'sign_link', 'preview_pdf']);
    expect(visibleDocActionKeys('awaiting_landlord', { ...base, canWrite: false })).toEqual(['preview_pdf']);
  });

  it('已完成：下載已簽 PDF、Audit Trail File 與預覽 PDF；示範模式沒有 Audit Trail File', () => {
    expect(keys('completed')).toEqual(['signed_pdf', 'audit_trail', 'preview_pdf']);
    expect(keys('completed', { mock: true })).toEqual(['signed_pdf', 'preview_pdf']);
  });

  it('已拒簽與已撤回：複製為新草稿與預覽 PDF', () => {
    for (const status of ['declined', 'voided'] as const) expect(keys(status)).toEqual(['copy', 'preview_pdf']);
  });

  it('沒有寫入權限（viewer、案件成員）時，七種狀態都沒有寫入操作，讀取操作照舊', () => {
    for (const status of CONTRACT_STATUSES) {
      const shown = keys(status, { canWrite: false });
      for (const key of shown) expect(WRITE_ACTION_KEYS).not.toContain(key);
    }
    expect(keys('draft', { canWrite: false })).toEqual(['preview_pdf']);
    expect(keys('completed', { canWrite: false })).toEqual(['signed_pdf', 'audit_trail', 'preview_pdf']);
    expect(keys('voided', { canWrite: false })).toEqual(['preview_pdf']);
  });

  it('只有簽署中的合約有撤回；只有已拒簽與已撤回有複製；只有草稿有繼續編輯；只有已完成有已簽 PDF', () => {
    const only = (key: DocActionKey, statuses: readonly string[]) =>
      expect(CONTRACT_STATUSES.filter((s) => keys(s).includes(key)).sort()).toEqual([...statuses].sort());
    only('edit', ['draft']);
    only('void', ['awaiting_tenant', 'awaiting_landlord', 'awaiting_practitioner']);
    only('copy', ['declined', 'voided']);
    only('signed_pdf', ['completed']);
  });
});

describe('visibleDocActionKeys：畫面接得上的操作', () => {
  it('撤回與複製為新草稿已接上（#943）：簽署中有撤回，已撤回與已拒簽有複製，草稿與已完成都沒有', () => {
    for (const status of ['awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord'] as const) expect(visibleDocActionKeys(status, base)).toContain('void');
    for (const status of ['declined', 'voided'] as const) expect(visibleDocActionKeys(status, base)).toEqual(['copy', 'preview_pdf']);
    for (const status of ['draft', 'completed'] as const) {
      expect(visibleDocActionKeys(status, base)).not.toContain('void');
      expect(visibleDocActionKeys(status, base)).not.toContain('copy');
    }
    // 案件成員與 viewer 看不到
    for (const status of CONTRACT_STATUSES) {
      const shown = visibleDocActionKeys(status, { ...base, canWrite: false });
      expect(shown).not.toContain('void');
      expect(shown).not.toContain('copy');
    }
  });

  it('草稿沒有繼續編輯：舊的建約頁已不再有路由，新版草稿續編（#949）接上前不顯示（#955）', () => {
    expect(visibleDocActionKeys('draft', base)).toEqual(['preview_pdf']);
  });
});
