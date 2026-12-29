import type { createMockProvider } from '@/lib/signing-module/mock-adapter';
import type { createPaperProvider } from '@/lib/signing-module/paper-adapter';
import type { SigningProvider } from '@/lib/signing-module/provider';

// 在服務商建立簽署任務的期間做事：那時送簽正在處理中（#1639）。只給測試用，用法：
//   vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
//     (await import('<這個檔>')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()));
//   createTaskHook.during = async () => { ... };   // 只執行一次。丟出例外就是服務商拒絕
// 紙本送出也要掛勾時，另外對 '@/lib/signing-module/paper-adapter' 用 withPaperCreateTaskHook（#1664）。

type CreateTask = SigningProvider['createTask'];
type DownloadFile = SigningProvider['downloadFile'];

/** created、voided 是服務商建立與撤回過的任務編號，由使用的測試自己清空。 */
export const createTaskHook: { during: ((input: Parameters<CreateTask>[0]) => Promise<void>) | null; created: string[]; voided: string[] } = { during: null, created: [], voided: [] };

/** 服務商回傳已簽文件的期間做事，並決定回傳的內容。丟出例外就是服務商拒絕。設了就一直有效，由使用的測試自己清掉。 */
export const downloadFileHook: { run: DownloadFile | null } = { run: null };

/** 服務商處理撤回或重寄的期間做事，只執行一次。模擬的服務商平常不能重寄，canResend 是 true 時可以，resent 是重寄的收件人。 */
export const vendorCallHook: { during: (() => Promise<void>) | null; canResend: boolean; resent: string[] } = { during: null, canResend: false, resent: [] };
async function duringVendorCall(): Promise<void> {
  const during = vendorCallHook.during;
  vendorCallHook.during = null;
  await during?.();
}

const hooked = <P extends Pick<SigningProvider, 'createTask' | 'voidTask' | 'downloadFile' | 'resend' | 'unsupported'>>(provider: P): P => ({
  ...provider,
  get unsupported() {
    return vendorCallHook.canResend ? { ...provider.unsupported, resend: undefined } : provider.unsupported;
  },
  resend: async (taskRef: string, email: string) => {
    if (!vendorCallHook.canResend) return provider.resend(taskRef, email);
    await duringVendorCall();
    vendorCallHook.resent.push(email);
  },
  createTask: async (input: Parameters<CreateTask>[0]) => {
    const during = createTaskHook.during;
    createTaskHook.during = null;
    await during?.(input);
    const task = await provider.createTask(input);
    createTaskHook.created.push(task.taskRef);
    return task;
  },
  voidTask: async (taskRef: string) => {
    await duringVendorCall();
    await provider.voidTask(taskRef);
    createTaskHook.voided.push(taskRef);
  },
  downloadFile: async (taskRef: string, kind: Parameters<DownloadFile>[1]) => (downloadFileHook.run ?? provider.downloadFile)(taskRef, kind),
});

export function withCreateTaskHook<M extends { createMockProvider: typeof createMockProvider }>(real: M): M {
  return { ...real, createMockProvider: (...args: Parameters<typeof createMockProvider>) => hooked(real.createMockProvider(...args)) };
}

export function withPaperCreateTaskHook<M extends { createPaperProvider: typeof createPaperProvider }>(real: M): M {
  return { ...real, createPaperProvider: (...args: Parameters<typeof createPaperProvider>) => hooked(real.createPaperProvider(...args)) };
}
