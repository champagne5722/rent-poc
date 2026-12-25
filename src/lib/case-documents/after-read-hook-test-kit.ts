import type { appendDisclosureSignaturePage } from './disclosure-pdf';

// 在送簽讀完說明書的檔案之後、寫入「送簽處理中」之前做事（#1641）。只給測試用，用法：
//   vi.mock('@/lib/case-documents/disclosure-pdf', async (importOriginal) =>
//     (await import('<這個檔>')).withAfterReadHook(await importOriginal<typeof import('@/lib/case-documents/disclosure-pdf')>()));
//   afterReadHook.run = async () => { ... };   // 只執行一次

export const afterReadHook: { run: (() => Promise<void>) | null } = { run: null };

export function withAfterReadHook<M extends { appendDisclosureSignaturePage: typeof appendDisclosureSignaturePage }>(real: M): M {
  return {
    ...real,
    appendDisclosureSignaturePage: async (...args: Parameters<typeof appendDisclosureSignaturePage>) => {
      const run = afterReadHook.run;
      afterReadHook.run = null;
      await run?.();
      return real.appendDisclosureSignaturePage(...args);
    },
  };
}
