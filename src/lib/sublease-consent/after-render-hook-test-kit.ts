import type { generateSubleaseConsentPdf } from './pdf';

// 在產生附件二的 PDF 之後、寫入「送簽處理中」之前做事（#1667）。只給測試用，用法：
//   vi.mock('@/lib/sublease-consent/pdf', async (importOriginal) =>
//     (await import('<這個檔>')).withAfterConsentRenderHook(await importOriginal<typeof import('@/lib/sublease-consent/pdf')>()));
//   afterConsentRenderHook.run = async () => { ... };   // 只執行一次

export const afterConsentRenderHook: { run: (() => Promise<void>) | null } = { run: null };

export function withAfterConsentRenderHook<M extends { generateSubleaseConsentPdf: typeof generateSubleaseConsentPdf }>(real: M): M {
  return {
    ...real,
    generateSubleaseConsentPdf: async (...args: Parameters<typeof generateSubleaseConsentPdf>) => {
      const rendered = await real.generateSubleaseConsentPdf(...args);
      const run = afterConsentRenderHook.run;
      afterConsentRenderHook.run = null;
      await run?.();
      return rendered;
    },
  };
}
