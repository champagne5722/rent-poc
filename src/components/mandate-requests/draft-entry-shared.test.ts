// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 申請詳情與詢問的擬約入口接新版（#948）：委託管理與委託租賃經建立案件共用的送出函式，成功導到新版文件頁；
// 擬約入口不再有「先隱藏」的開關。畫面行為在 mil-210-screens.test.ts、request-detail-notices.test.ts 與 InquiryDetail.test.ts。
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

describe('擬約入口接新版（#948）', () => {
  it('申請詳情的擬約經 submitNewCase，不另打 /api/contracts，成功不再導到 /edit', () => {
    const src = read('src/components/mandate-requests/DraftContractEntry.tsx');
    expect(src).toContain("from '@/lib/case-create/submit'");
    expect(src).toContain('submitNewCase(');
    expect(src).not.toContain("fetch('/api/contracts'");
    expect(src).not.toContain('/edit`');
  });

  it('詢問的擬約成功後導到新版文件頁', () => {
    const src = read('src/components/InquiryDetail.tsx');
    expect(src).toContain('draftPageHref(');
    expect(src).not.toContain('draftEditHref');
  });

  it('擬約入口的顯示開關已移除', () => {
    for (const path of ['src/components/InquiryDetail.tsx', 'src/components/mandate-requests/DraftContractEntry.tsx', 'src/components/mandate-requests/RequestUnitsSection.tsx', 'src/components/mandate-requests/PracticeRequestDetail.tsx', 'src/lib/inquiries/display.ts', 'src/lib/mandate-requests/practice-detail.ts']) {
      expect(read(path), path).not.toContain('DRAFT_ENTRY_AVAILABLE');
    }
  });
});
