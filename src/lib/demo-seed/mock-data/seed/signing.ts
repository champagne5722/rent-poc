import { createContractSubscriber } from '../../../contract-signing';
import { createCertificateSubscriber } from '../../../inspection-certificates/subscriber';
import { createCaseDocumentSubscriber } from '../../../case-documents/subscriber';
import { createCoOwnerConsentSubscriber } from '../../../co-owner-consent/signing-subscriber';
import { createDsFetch, dottedsignEnvironment, verifySignersEnabled } from '../../../dottedsign';
import { buildObjectKey, getFileStore, sha256Hex, type FileStore } from '../../../file-store';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { OrgContext, OrgTx } from '../../../pg/with-tx';
import { createLivePracticeRegistry, registerLivePracticeRegistry, txRunner } from '../../../practice-registry';
import { createDottedSignProvider } from '../../../signing-module/dottedsign-adapter';
import { createMockProvider } from '../../../signing-module/mock-adapter';
import { createSigningModule, type SigningModule } from '../../../signing-module/module';
import type { SigningProvider } from '../../../signing-module/provider';
import type { OrgCode } from '../codes';
import { orgOf, type OrgHandle, type SeedCtx } from './ctx';

// 種子用的簽署模組（#856）。與網站同一組簽署程式碼，差別三項：
// 1. 簽署服務商是模擬的（不呼叫點點簽）。例外（#973）：live 模式（有點點簽金鑰）下，還在簽署中的文件向點點簽沙盒建真的任務，
//    讓示範時能用「取得簽署連結」真的簽；已完成的歷史沒有簽署連結的問題，照舊用模擬服務商。
// 2. 組織脈絡固定是這個組織的第一位管理員，不讀請求。
// 3. 時鐘由種子逐步撥：送簽與每個簽署事件都帶回溯的時間（options.at），資料庫只對 demo_seeder 放行（ADR-0115）。
//
// 模擬的簽署服務商一次執行只建一個（#934）。它把送簽時的 PDF 留在記憶體，全員完成時交回來存成已簽 PDF。
// 送簽與完成在不同的時間點，各自呼叫 seedSigning；服務商各建一個的話，完成時找不到送簽時的 PDF，已簽 PDF 保存失敗。
// 已簽 PDF 存進 signed-document 的 FileStore（示範站是 Cloud Storage），網站重新啟動後照樣從那裡讀，不依賴這個記憶體。
const mockProviders = new WeakMap<SeedCtx, SigningProvider>();

function mockProviderOf(ctx: SeedCtx): SigningProvider {
  let provider = mockProviders.get(ctx);
  if (!provider) {
    provider = createMockProvider({});
    mockProviders.set(ctx, provider);
  }
  return provider;
}

/**
 * 送簽 PDF 的暫存位置。已簽 PDF 存好之後由補資料刪掉（backfill/brokered-lease.ts）。
 * 檔名只用文件編號，不含任務編號的亂數尾碼：寫好暫存、任務還沒寫進資料庫就中斷時，重新送簽會蓋掉同一個檔，不留殘檔。
 */
export const sentPdfKey = (orgId: string, taskRef: string) => buildObjectKey(orgId, 'demo-seed-sent', `${taskRef.replace(/-[0-9a-f]{8}$/, '')}.pdf`);

/**
 * 模擬服務商加上送簽 PDF 的暫存（ctx.keepSentPdf，#1214）。送簽時另存一份，之後的行程沒有那次的記憶體也拿得到。
 * 存不進去時送簽失敗，文件停在草稿，不會留下簽得完卻沒有已簽 PDF 的任務。
 */
function keepingSentPdf(base: SigningProvider, files: FileStore, orgId: string): SigningProvider {
  return {
    ...base,
    createTask: async (input) => {
      const task = await base.createTask(input);
      await files.write(sentPdfKey(orgId, task.taskRef), input.document.pdf, { contentType: 'application/pdf' });
      return task;
    },
    downloadFile: async (taskRef, kind) => (kind === 'signed_pdf' ? await files.read(sentPdfKey(orgId, taskRef)) : null) ?? base.downloadFile(taskRef, kind),
  };
}

/**
 * 已簽 PDF 的位置固定。檔案寫好、資料庫還沒記下就中斷時，重跑會再寫同一個位置。
 * 內容相同就不重寫：Cloud Storage 的覆寫需要刪除權限，補資料的身分對已簽文件沒有這個權限（#1252）。
 */
function skippingSameContent(files: FileStore): FileStore {
  return {
    ...files,
    write: async (key, bytes, meta) => {
      const existing = await files.read(key);
      if (existing && Buffer.from(existing).equals(Buffer.from(bytes))) return { sha256: sha256Hex(bytes), byteSize: bytes.length };
      return files.write(key, bytes, meta);
    },
  };
}

const liveProviders = new WeakMap<SeedCtx, SigningProvider | null>();

/**
 * live 模式的點點簽服務商；mock 模式回 null（種子的行為與以前相同）。
 * deps.signingProvider 優先（測試用假的）；沒給時 deps.env 有 DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET 就建真的，
 * 連線與 token 用 createDsFetch(env)：判斷是不是 live 與實際連線讀同一份 env，不讀 process.env。金鑰不經過這裡的任何輸出。
 */
export function liveProviderOf(ctx: SeedCtx): SigningProvider | null {
  if (liveProviders.has(ctx)) return liveProviders.get(ctx) ?? null;
  const env = ctx.deps.env ?? {};
  const secret = env.DOTTEDSIGN_CLIENT_SECRET;
  const provider = ctx.deps.signingProvider ?? (env.DOTTEDSIGN_CLIENT_ID && secret ? createDottedSignProvider({ request: createDsFetch(env), clientSecret: secret, verifySigners: verifySignersEnabled(env), environment: dottedsignEnvironment(env) }) : null);
  liveProviders.set(ctx, provider);
  return provider;
}

export interface SeedSigning {
  signing: SigningModule;
  /** live 模式的簽署模組，送簽時向點點簽沙盒建任務。mock 模式是 null。用 sendingModuleOf 選。 */
  sandbox: SigningModule | null;
  /** 撥到某個時間。審閱期的閘門與各訂閱者的「現在」都讀它。 */
  setClock(at: Date): void;
  /** 執業人員登錄：送簽與簽署時查業別與證書的執業登錄，用這個組織的身分，判定時點是撥好的時鐘。呼叫端用完要 release。 */
  useRegistry(): void;
  releaseRegistry(): void;
  /** 呼叫端已經在交易內、又要查登錄時用（交易不得巢狀）：fn 執行期間登錄改用這個 tx 查，結束後換回 useRegistry 的那一個。 */
  withRegistryIn: <R>(tx: OrgTx, fn: () => Promise<R>) => Promise<R>;
  inOrg: <R>(fn: (tx: OrgTx) => Promise<R>) => Promise<R>;
}

export function seedSigning(ctx: SeedCtx, orgCode: OrgCode): SeedSigning {
  return seedSigningFor(ctx, orgOf(ctx, orgCode));
}

/** 同 seedSigning，組織直接給控制代碼：驗收組織（acceptance.ts）不在規格的組織代碼表內。 */
export function seedSigningFor(ctx: SeedCtx, org: OrgHandle): SeedSigning {
  const orgCtx = { kind: 'org' as const, orgId: org.orgId, partyId: org.admin.partyId };
  let clock = ctx.now;
  const now = () => clock;
  const stored = ctx.deps.store ?? getFileStore('signed-document');
  const files = ctx.keepSentPdf ? skippingSameContent(stored) : stored;
  // 每個交易都把資料庫的「現在」撥到種子的時鐘：業別核對、申請有效、物件核對這些在讀取當下判定的規則，才會用當時的狀態（ADR-0115 第 4 點）
  const atClock = <R,>(c: OrgContext, fn: (tx: OrgTx) => Promise<R>) =>
    withTx(c, async (tx) => {
      await setSeedClock(tx, clock);
      return fn(tx);
    });
  const moduleOf = (provider: SigningProvider) => createSigningModule({
    provider,
    subscribers: {
      contract: createContractSubscriber({ now }),
      handover_certificate: createCertificateSubscriber(),
      co_owner_consent: createCoOwnerConsentSubscriber(),
      sublease_consent: createCaseDocumentSubscriber('sublease_consent', { now }),
      property_disclosure: createCaseDocumentSubscriber('property_disclosure', { now }),
    },
    files,
    db: {
      requestOrg: async () => orgCtx,
      inOrg: (c, fn) => atClock(c, fn),
      inControl: (fn) => withTx({ kind: 'control' }, fn),
    },
    now,
  });
  const live = liveProviderOf(ctx);
  const installRegistry = () => registerLivePracticeRegistry(createLivePracticeRegistry({ run: (fn) => atClock(orgCtx, fn), now }));
  return {
    signing: moduleOf(ctx.keepSentPdf ? keepingSentPdf(mockProviderOf(ctx), files, org.orgId) : mockProviderOf(ctx)),
    sandbox: live ? moduleOf(live) : null,
    setClock: (at) => {
      clock = at;
    },
    useRegistry: installRegistry,
    releaseRegistry: () => registerLivePracticeRegistry(null),
    withRegistryIn: async (tx, fn) => {
      registerLivePracticeRegistry(createLivePracticeRegistry({ run: txRunner(tx), now }));
      try {
        return await fn();
      } finally {
        installRegistry();
      }
    },
    inOrg: (fn) => atClock(orgCtx, fn),
  };
}

/**
 * 送簽用的簽署模組。live 模式下，只送到簽署中的文件（target 是 signing）交給點點簽沙盒，
 * 要走到完成的歷史照舊用模擬服務商（模擬服務商才能代簽署人簽）。mock 模式一律是模擬服務商。
 */
export function sendingModuleOf(s: SeedSigning, target: 'signing' | 'completed'): SigningModule {
  return target === 'signing' && s.sandbox ? s.sandbox : s.signing;
}
