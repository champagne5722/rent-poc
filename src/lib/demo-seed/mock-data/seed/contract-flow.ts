import { ownerNameOf, refreshOwnerName } from '../../../contracts/owner-name';
import { getContract, saveDraft, setDraftSigningMethod, setReviewDelivery } from '../../../contracts';
import { sendContractForSigning, type ContractSendResult } from '../../../contracts/send';
import { defaultFieldRect } from '../../../signature-layout';
import { routeSignatures } from '../../../signature-routing';
import { loadContractRoutingFacts } from '../../../signature-routing/repository';
import { getMandateItems } from '../../../mandate-schedule/repository';
import { statusAnnexPageMap } from '../../../status-annex/server';
import { signatureBlockLayout } from '../../../pdf-layout';
import type { Contract, ContractFields, ManagementContractFields, SignatureField } from '../../../types';
import { withCaseMemberTx } from '../../../case-store/member-tx';
import { readMandatorContact, writeMandatorContact } from '../../../case-store/mandator-contact';
import { MANDATOR_NOTICE_TEXT_VERSION, mandatorNoticeState, recordedMandatorChoice } from '../../../mandator-notice-choice';
import { setSeedClock } from '../../../pg/seed-clock';
import type { OrgTx } from '../../../pg/with-tx';
import { sendingModuleOf, type SeedSigning } from './signing';

// 合約從草稿走到送簽、簽署與完成的共用流程（build-order：contracts_content、contracts_state）。
// 每一步都呼叫正式的函式（送簽核心、簽署模組），時間用回溯的值；資料庫只對 demo_seeder 放行，並在稽核鏈留下紀錄（ADR-0115）。

export class FlowBlocked extends Error {}

export interface ContractTimes {
  /** 審閱期的交付日（臺北日期）。沒有審閱期的合約類型不用。 */
  deliveredOn?: string;
  sentAt: Date;
  /** 每位簽署人簽署的時間，依簽署順序。比簽署人少時，只推進到這裡。 */
  signedAt: readonly Date[];
  /** 全員簽完後完成的時間。 */
  completedAt?: Date;
}

export async function contractIdOfCase(s: SeedSigning, caseId: string): Promise<string> {
  const id = await s.inOrg(async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.contracts WHERE case_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [caseId])).rows[0]?.id);
  if (!id) throw new FlowBlocked('案件沒有合約草稿');
  return id;
}

/** 簽名框：依分流規則算出的每個席位各一框，落點用編輯器的預設值。需要現況確認附件頁簽章的席位另在附件頁加一框。 */
export async function signatureFieldsFor(tx: OrgTx, contract: Contract): Promise<SignatureField[]> {
  const loaded = await loadContractRoutingFacts(tx, contract.id);
  if (!loaded.ok) throw new FlowBlocked(loaded.reason);
  const route = routeSignatures(loaded.facts);
  if (route.kind !== 'sequence') throw new FlowBlocked('這份合約的分流規則不送簽');
  const items = contract.contract_type === 'management' ? await getMandateItems(tx, contract.id) : undefined;
  const pages = await statusAnnexPageMap(contract, items);
  const seats = route.plan.seats;
  const blockSeats = seats.map((seat) => ({ role: seat.role, slot: seat.ruleId }));
  void signatureBlockLayout;
  const signaturePage = pages?.signaturePage ?? 0;
  const fields: SignatureField[] = [];
  for (const seat of seats) {
    const base = { signer: seat.role, slot: seat.ruleId } as const;
    const place = (page: number): SignatureField => {
      const rect = defaultFieldRect({ ...base, seats: blockSeats, page, signaturePage, ...(pages?.statusAnnexPage != null ? { statusAnnex: { page: pages.statusAnnexPage, slots: seats.filter((s) => s.requiredFieldPages.includes('status_annex')).map((s) => s.ruleId) } } : {}), existing: fields });
      return { id: `f-${seat.ruleId}-${page}`, ...base, page, ...rect };
    };
    fields.push(place(signaturePage));
    if (seat.requiredFieldPages.includes('status_annex') && pages?.statusAnnexPage != null) fields.push(place(pages.statusAnnexPage));
  }
  return fields;
}

/** 選線上簽署（#1137：新草稿還沒選，送簽前一定要選），寫入欄位與簽名框，再記交付日（欄位一動資料庫會清掉交付日，所以交付日排最後）。 */
export async function fillAndDeliver(s: SeedSigning, contractId: string, patch: Partial<ContractFields> | Record<string, unknown>, times: ContractTimes, at: Date): Promise<void> {
  const management = await s.inOrg(async (tx) => {
    const current = await getContract(tx, contractId, 'update');
    if (!current) throw new FlowBlocked('合約不存在');
    // 屋主那一方的姓名和存檔 API 一樣重新帶入核對過的姓名（#1286），交付之後送簽才不會改到內容
    const fields = await refreshOwnerName(tx, current, withMandatorChoiceOf(current, { ...current.fields, ...patch } as ContractFields), ownerNameOf(current));
    await setDraftSigningMethod(tx, contractId, 'online', at);
    await saveDraft(tx, contractId, { fields, signature_fields: current.signature_fields }, at);
    const withFields = (await getContract(tx, contractId))!;
    const signature_fields = await signatureFieldsFor(tx, withFields);
    await saveDraft(tx, contractId, { fields, signature_fields }, at);
    return current.contract_type === 'management';
  });
  // 委託人本人選電子通知（#1321）：選完內容有變，交付日照規則清空，所以排在記錄交付日之前
  if (management) await mandatorChoosesNotice(s, contractId, at);
  if (times.deliveredOn) await s.inOrg((tx) => setReviewDelivery(tx, contractId, times.deliveredOn!));
}

/** 業者存檔不能動委託人的選擇：補丁的 managementTerms 整段蓋上去時，把草稿上委託人本人選的放回去。 */
function withMandatorChoiceOf(current: Contract, fields: ContractFields): ContractFields {
  if (current.contract_type !== 'management') return fields;
  const kept = recordedMandatorChoice(current.fields as ManagementContractFields);
  const next = fields as ManagementContractFields;
  const { mandator: _dropped, ...notice } = next.managementTerms?.electronicNotice ?? {};
  void _dropped;
  return { ...next, managementTerms: { ...next.managementTerms, electronicNotice: kept ? { ...notice, mandator: kept } : notice } } as ContractFields;
}

/** 種子的委託人選擇：兩項都同意。 */
const SEED_MANDATOR_NOTICE = { email: true, platform: true, textVersion: MANDATOR_NOTICE_TEXT_VERSION };

/**
 * 委託人本人選電子通知（#1321）。種子和網站一樣走委託人的入口（withCaseMemberTx 與 writeMandatorContact），
 * 選的人是案件的委託人，時間是種子的時鐘。業者的交易寫不進去（migration 0462）。代辦帳號、舊範本與已選過的不動。
 */
export async function mandatorChoosesNotice(s: SeedSigning, contractId: string, at: Date): Promise<void> {
  const found = await s.inOrg(async (tx) => {
    const contract = await getContract(tx, contractId);
    if (!contract || contract.contract_type !== 'management' || mandatorNoticeState(contract.fields as ManagementContractFields) !== 'pending') return null;
    const { rows } = await tx.query<{ case_id: string; party_id: string }>(
      `SELECT m.case_id, m.party_id FROM org.contracts c JOIN org.case_members m ON m.org_id = c.org_id AND m.case_id = c.case_id
        WHERE c.id = $1 AND m.relation = 'mandator' AND m.valid_period @> now() ORDER BY m.id LIMIT 1`,
      [contractId],
    );
    return rows[0] ?? null;
  });
  if (!found) return;
  await withCaseMemberTx({ kind: 'party', userId: found.party_id, partyId: found.party_id, requestId: 'demo-seed' }, { caseId: found.case_id, action: 'management.fill_mandator_contact' }, async (tx) => {
    await setSeedClock(tx, at);
    const view = await readMandatorContact(tx);
    if (!view) throw new FlowBlocked('委託人讀不到合約');
    const result = await writeMandatorContact(tx, view.contact, SEED_MANDATOR_NOTICE);
    if (!result.ok) throw new FlowBlocked('委託人選電子通知時合約已不是草稿');
  });
}

/** target 是合約要走到哪裡。live 模式下 signing 的合約向點點簽沙盒送簽（簽署人一位也不代簽），completed 照舊用模擬服務商。 */
export async function sendAndSign(s: SeedSigning, contractId: string, times: ContractTimes, target: 'signing' | 'completed' = 'completed'): Promise<ContractSendResult> {
  s.setClock(times.sentAt);
  const sent = await sendContractForSigning({ inOrg: s.inOrg, signing: sendingModuleOf(s, target), now: times.sentAt }, contractId, 'online');
  if (sent.kind !== 'sent') return sent;
  const subject = { type: 'contract', id: contractId } as const;
  for (const at of times.signedAt) {
    s.setClock(at);
    await s.signing.simulateEvent(subject, 'signed', undefined, { at });
  }
  if (times.completedAt) {
    s.setClock(times.completedAt);
    await s.signing.simulateEvent(subject, 'completed', undefined, { at: times.completedAt });
  }
  return sent;
}
