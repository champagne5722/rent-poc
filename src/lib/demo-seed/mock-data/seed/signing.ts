import { createContractSubscriber } from '../../../contract-signing';
import { createCertificateSubscriber } from '../../../inspection-certificates/subscriber';
import { createCaseDocumentSubscriber } from '../../../case-documents/subscriber';
import { createCoOwnerConsentSubscriber } from '../../../co-owner-consent/signing-subscriber';
import { getFileStore } from '../../../file-store';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { OrgContext, OrgTx } from '../../../pg/with-tx';
import { createLivePracticeRegistry, registerLivePracticeRegistry } from '../../../practice-registry';
import { createMockProvider } from '../../../signing-module/mock-adapter';
import { createSigningModule, type SigningModule } from '../../../signing-module/module';
import type { SigningProvider } from '../../../signing-module/provider';
import type { OrgCode } from '../codes';
import { orgOf, type SeedCtx } from './ctx';

// 種子用的簽署模組（#856）。與網站同一組簽署程式碼，差別三項：
// 1. 簽署服務商一律是模擬的（不呼叫點點簽）。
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

export interface SeedSigning {
  signing: SigningModule;
  /** 撥到某個時間。審閱期的閘門與各訂閱者的「現在」都讀它。 */
  setClock(at: Date): void;
  /** 執業人員登錄：送簽與簽署時查業別與證書的執業登錄，用這個組織的身分，判定時點是撥好的時鐘。呼叫端用完要 release。 */
  useRegistry(): void;
  releaseRegistry(): void;
  inOrg: <R>(fn: (tx: OrgTx) => Promise<R>) => Promise<R>;
}

export function seedSigning(ctx: SeedCtx, orgCode: OrgCode): SeedSigning {
  const org = orgOf(ctx, orgCode);
  const orgCtx = { kind: 'org' as const, orgId: org.orgId, partyId: org.admin.partyId };
  let clock = ctx.now;
  const now = () => clock;
  const files = ctx.deps.store ?? getFileStore('signed-document');
  // 每個交易都把資料庫的「現在」撥到種子的時鐘：業別核對、申請有效、物件核對這些在讀取當下判定的規則，才會用當時的狀態（ADR-0115 第 4 點）
  const atClock = <R,>(c: OrgContext, fn: (tx: OrgTx) => Promise<R>) =>
    withTx(c, async (tx) => {
      await setSeedClock(tx, clock);
      return fn(tx);
    });
  const signing = createSigningModule({
    provider: mockProviderOf(ctx),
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
  return {
    signing,
    setClock: (at) => {
      clock = at;
    },
    useRegistry: () => registerLivePracticeRegistry(createLivePracticeRegistry({ run: (fn) => atClock(orgCtx, fn), now })),
    releaseRegistry: () => registerLivePracticeRegistry(null),
    inOrg: (fn) => atClock(orgCtx, fn),
  };
}
