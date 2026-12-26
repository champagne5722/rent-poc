import { describe, expect, it } from 'vitest';
import { CONTRACT_STATUSES } from '../types';
import { caseMainActionKeys, docActionKeys, primaryDocAction, visibleDocActionKeys, WRITE_ACTION_KEYS, type DocActionKey } from './actions';

const base = { canWrite: true, hasCurrentSigner: true, paper: false };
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

  it('文件頁接上重寄與簽署連結，位置在預覽 PDF 之前', () => {
    expect(visibleDocActionKeys('awaiting_landlord', base)).toEqual(['void', 'resend', 'sign_link', 'preview_pdf']);
    expect(visibleDocActionKeys('awaiting_landlord', { ...base, canWrite: false })).toEqual(['preview_pdf']);
  });

  it('已完成：下載已簽 PDF、簽署紀錄檔 與預覽 PDF，不依簽署模式分支（#982）', () => {
    expect(keys('completed')).toEqual(['signed_pdf', 'audit_trail', 'preview_pdf']);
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

describe('撤回看自己的權限，不跟著寫入權限（#1668）', () => {
  it('不能寫、能撤回：只有簽署中的合約多出撤回，其他寫入操作都沒有', () => {
    for (const status of CONTRACT_STATUSES) {
      const shown = docActionKeys(status, { ...base, canWrite: false, canVoid: true, canSign: false, sendable: true });
      const signing = ['awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord'].includes(status);
      expect(shown.filter((key) => WRITE_ACTION_KEYS.includes(key)), status).toEqual(signing ? ['void'] : []);
    }
  });

  it('能寫、不能撤回：簽署中沒有撤回，重寄與簽署連結照自己的權限', () => {
    expect(docActionKeys('awaiting_tenant', { ...base, canVoid: false })).toEqual(['resend', 'sign_link', 'preview_pdf']);
    expect(docActionKeys('awaiting_tenant', { ...base, canVoid: true, canSign: false })).toEqual(['void', 'preview_pdf']);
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

  it('草稿有繼續編輯：連到新版草稿續編（#949）', () => {
    expect(visibleDocActionKeys('draft', base)).toEqual(['edit', 'preview_pdf']);
  });
});

describe('補抓已簽文件與紙本的 簽署紀錄檔（#942）', () => {
  const files = { ...base, canRefetch: true, filesMissing: true };

  it('已完成、已簽檔有缺、能補抓的人：補抓出現在下載之後、預覽 PDF 之前', () => {
    expect(visibleDocActionKeys('completed', files)).toEqual(['signed_pdf', 'audit_trail', 'refetch_files', 'preview_pdf']);
  });

  it('檔案都在、或沒有補抓權限：沒有補抓；沒給旗標時視為沒有缺', () => {
    expect(visibleDocActionKeys('completed', { ...files, filesMissing: false })).not.toContain('refetch_files');
    expect(visibleDocActionKeys('completed', { ...files, canRefetch: false })).not.toContain('refetch_files');
    expect(visibleDocActionKeys('completed', base)).not.toContain('refetch_files');
  });

  it('未完成的合約沒有已簽 PDF，也沒有補抓', () => {
    for (const status of CONTRACT_STATUSES.filter((s) => s !== 'completed')) {
      const shown = visibleDocActionKeys(status, files);
      expect(shown).not.toContain('signed_pdf');
      expect(shown).not.toContain('refetch_files');
    }
  });

  it('補抓是寫入操作：viewer 與案件成員看不到', () => {
    expect(WRITE_ACTION_KEYS).toContain('refetch_files');
    expect(visibleDocActionKeys('completed', { ...files, canWrite: false, canRefetch: false })).toEqual(['signed_pdf', 'audit_trail', 'preview_pdf']);
  });

  it('紙本簽署沒有 簽署紀錄檔，不出現下載，不讓使用者點到 409', () => {
    expect(keys('completed', { paper: true })).toEqual(['signed_pdf', 'preview_pdf']);
  });
});

describe('送簽與案件詳情的主要動作（#945）', () => {
  const ready = { ...base, sendable: true };

  it('草稿填完、可簽日已到才有送簽；沒填完或沒給旗標時沒有，不讓人按了才被擋', () => {
    expect(visibleDocActionKeys('draft', ready)).toEqual(['edit', 'send', 'preview_pdf']);
    expect(visibleDocActionKeys('draft', { ...base, sendable: false })).toEqual(['edit', 'preview_pdf']);
    expect(visibleDocActionKeys('draft', base)).toEqual(['edit', 'preview_pdf']);
  });

  it('只有草稿有送簽；送簽是寫入操作，viewer 與案件成員看不到', () => {
    expect(WRITE_ACTION_KEYS).toContain('send');
    for (const status of CONTRACT_STATUSES.filter((s) => s !== 'draft')) expect(visibleDocActionKeys(status, ready)).not.toContain('send');
    expect(visibleDocActionKeys('draft', { ...ready, canWrite: false })).toEqual(['preview_pdf']);
  });

  it('主要動作：草稿可送簽時是送簽；已拒簽與已撤回是複製為新草稿；其他狀態沒有（撤回是危險動作，不是主要）', () => {
    expect(primaryDocAction(visibleDocActionKeys('draft', ready))).toBe('send');
    for (const status of ['declined', 'voided'] as const) expect(primaryDocAction(visibleDocActionKeys(status, ready))).toBe('copy');
    for (const status of ['awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord', 'completed'] as const) expect(primaryDocAction(visibleDocActionKeys(status, ready))).toBeNull();
    expect(primaryDocAction(visibleDocActionKeys('draft', base))).toBeNull();
  });

  it('每個狀態、每種權限，主要動作至多一個，而且一定在文件頁看得到的操作裡', () => {
    for (const status of CONTRACT_STATUSES) {
      for (const canWrite of [true, false]) {
        const shown = visibleDocActionKeys(status, { ...ready, canWrite });
        const primary = primaryDocAction(shown);
        if (primary) expect(shown).toContain(primary);
        expect(shown.filter((k) => k === 'send' || k === 'copy').length).toBeLessThanOrEqual(1);
      }
    }
  });

  it('案件詳情只放送簽、複製為新草稿、撤回三種，順序是主要動作在前、撤回在後；下載、重寄、預覽留在文件頁', () => {
    expect(caseMainActionKeys(visibleDocActionKeys('draft', ready))).toEqual(['send']);
    expect(caseMainActionKeys(visibleDocActionKeys('awaiting_tenant', ready))).toEqual(['void']);
    expect(caseMainActionKeys(visibleDocActionKeys('voided', ready))).toEqual(['copy']);
    expect(caseMainActionKeys(visibleDocActionKeys('completed', ready))).toEqual([]);
  });

  it('案件詳情的動作都來自文件頁同一份判斷：沒有寫入權限時兩邊都沒有', () => {
    for (const status of CONTRACT_STATUSES) {
      const shown = visibleDocActionKeys(status, { ...ready, canWrite: false });
      expect(caseMainActionKeys(shown)).toEqual([]);
    }
  });
});
