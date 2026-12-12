// 工作區加資訊區（#784，backoffice-ui 的 page-types.md「工作區加資訊區」）的資料形狀與建約精靈的資訊區內容。
// 資訊區只收這些結構化資料，不收任意的 React 內容，所以不會被塞進主要按鈕、卡片或說明段落（K35）。
// 檢核清單用精靈「下一步」與送簽的同一組擋下函式計算（K36），不另寫一份規則。

import { partyLabels, documentNameOf } from './labels';
import { SIGNING_METHOD_TEXT, type SigningMethodChoice } from './labels/paper-signing-labels';
import {
  fieldsStepItems,
  nextStepBlockReason,
  sendBlockReasons,
  wizardStepsFor,
  type WizardState,
} from './contract-wizard';
import { DEFAULT_CONTRACT_TYPE } from './contract-types';
import type { CaseState } from './cases/transitions';

/** 資訊區的一個步驟。done 是做完且沒有缺漏，error 是做過但還有缺漏，current 是目前這一步，todo 是還沒到。 */
export interface AsideStep {
  key: string;
  title: string;
  state: 'done' | 'error' | 'current' | 'todo';
}

/** 一條檢核。沒過的檢核必須有跳轉目標（K37）：精靈是步驟的索引。 */
export interface AsideCheck {
  key: string;
  label: string;
  ok: boolean;
  /** 沒過時的原因，一行。 */
  detail?: string;
  target: { step: number };
}

/** 摘要的一列：標籤加值。 */
export interface AsideFact {
  label: string;
  value: string;
}

export interface WorkspaceAsideData {
  /** 步驟區段的標題。精靈是「步驟」，詳情頁是流程的名稱，例如「簽署進度」。 */
  stepsTitle?: string;
  steps?: readonly AsideStep[];
  checks?: readonly AsideCheck[];
  facts?: readonly AsideFact[];
}

/** 還沒過的檢核數。 */
export function pendingCount(checks: readonly AsideCheck[] | undefined): number {
  return (checks ?? []).filter((check) => !check.ok).length;
}

/** 已完成的步驟可以點回去，還沒到的不能點（P7）。 */
export function canSelectStep(step: AsideStep): boolean {
  return step.state === 'done' || step.state === 'error';
}

/** 步驟的標題。選紙本時，簽署區那一步改成列印與簽章說明（#785）。 */
function stepTitle(step: { key: string; title: string }, state: WizardState): string {
  return step.key === 'signature' && state.signingMethod === 'paper' ? SIGNING_METHOD_TEXT.paperGuideTitle : step.title;
}

/** 建約精靈的步驟狀態：在目前之前的步驟，有缺漏是 error，沒有是 done。 */
export function contractWizardSteps(current: number, state: WizardState): AsideStep[] {
  return wizardStepsFor(state.contractType).map((step, index) => ({
    key: step.key,
    title: stepTitle(step, state),
    state: index === current ? 'current' : index > current ? 'todo' : nextStepBlockReason(index, state) ? 'error' : 'done',
  }));
}

/**
 * 建約精靈的檢核清單。欄位步驟每個必填欄位一條（fieldsStepItems），其他要填的步驟一條，用「下一步」的擋下函式判斷；最後一步另列送簽前檢核裡、各步沒涵蓋的原因（例如執業人員的指派）。
 * `extra` 是畫面狀態才知道的原因（例如線上簽署要先完成的審查），掛在最後一步。
 */
export function contractWizardChecks(state: WizardState, extra: readonly string[] = []): AsideCheck[] {
  const contractType = state.contractType ?? DEFAULT_CONTRACT_TYPE;
  const steps = wizardStepsFor(contractType);
  const lastStep = steps.length - 1;
  const covered = new Set<string>();
  const checks: AsideCheck[] = steps.slice(0, lastStep).flatMap((step, index) => {
    const reason = nextStepBlockReason(index, state);
    if (reason) covered.add(reason);
    // 欄位步驟逐欄列出（#803 步驟卡片的子項目）；其他步驟一步一條
    const items = fieldsStepItems(index, state);
    if (items && items.length > 0) {
      return items.map((item, i) => ({ key: `${step.key}-${i}`, label: item.label, ok: item.ok, target: { step: index } }));
    }
    return [{ key: step.key, label: stepTitle(step, state), ok: !reason, ...(reason ? { detail: reason } : {}), target: { step: index } }];
  });
  const rest = [...sendBlockReasons(state), ...extra].filter((reason, i, all) => !covered.has(reason) && all.indexOf(reason) === i);
  rest.forEach((reason, i) => {
    checks.push({ key: `send-${i}`, label: steps[lastStep].title, ok: false, detail: reason, target: { step: lastStep } });
  });
  return checks;
}

const money = (value: number) => `NT$ ${value.toLocaleString('zh-TW')}`;

/** 建約精靈的摘要：文件名、簽署方式，以及欄位有填的物件、雙方、租期與租金。沒填的不列。 */
export function contractWizardFacts(state: WizardState, signingMethod: SigningMethodChoice): AsideFact[] {
  const contractType = state.contractType ?? DEFAULT_CONTRACT_TYPE;
  const fields = state.fields as unknown as Record<string, unknown>;
  const text = (key: string) => (typeof fields[key] === 'string' && (fields[key] as string).trim() ? (fields[key] as string) : null);
  const num = (key: string) => (typeof fields[key] === 'number' ? (fields[key] as number) : null);
  const labels = partyLabels(contractType);
  const facts: AsideFact[] = [
    { label: '合約', value: documentNameOf(contractType) },
    { label: SIGNING_METHOD_TEXT.title, value: signingMethod === 'paper' ? SIGNING_METHOD_TEXT.paper : SIGNING_METHOD_TEXT.online },
  ];
  const property = text('propertyName') ?? text('propertyAddress');
  if (property) facts.push({ label: '物件', value: property });
  const partyA = text('landlordName');
  if (partyA) facts.push({ label: labels.partyA, value: partyA });
  const partyB = text('tenantName');
  if (partyB) facts.push({ label: labels.partyB, value: partyB });
  const start = text('startDate');
  const end = text('endDate');
  if (start && end) facts.push({ label: '期間', value: `${start} 至 ${end}` });
  const rent = num('rent');
  if (rent !== null) facts.push({ label: '月租金', value: money(rent) });
  return facts;
}

/** 簽署進度的一步（signing-steps 的 SigningStep 的子集），詳情頁的資訊區用。 */
export interface SigningProgressStep {
  fullLabel: string;
  name: string | null;
  state: 'signed' | 'current' | 'waiting' | 'declined';
}

const SIGNING_STATE: Record<SigningProgressStep['state'], AsideStep['state']> = { signed: 'done', current: 'current', waiting: 'todo', declined: 'error' };

/**
 * 合約詳情的簽署進度（#786）：一位簽署人一步，最後一步是「完成」。點不了，只顯示。
 * 步驟名稱寫出稱謂與姓名，還沒指定簽署人時只寫稱謂。
 */
export function contractSigningAsideSteps(steps: readonly SigningProgressStep[], completed: boolean): AsideStep[] {
  return [
    ...steps.map((step, index) => ({
      key: `signer-${index}`,
      title: step.name ? `${step.fullLabel}：${step.name}` : step.fullLabel,
      state: SIGNING_STATE[step.state],
    })),
    { key: 'completed', title: '完成', state: completed ? 'done' : 'todo' },
  ];
}

/** 合約詳情的摘要（#786）：狀態放第一列，其他沿用建約精靈的摘要。 */
export function contractDetailFacts(state: WizardState, signingMethod: SigningMethodChoice, statusLabel: string): AsideFact[] {
  return [{ label: '狀態', value: statusLabel }, ...contractWizardFacts(state, signingMethod)];
}

/** 案件的階段（#787）。租賃類：擬約、簽約、履約、退租、結算、結案；委託管理：擬約、簽約、委託中、結束。 */
const LEASE_PHASES = [
  { key: 'draft', title: '擬約' },
  { key: 'signing', title: '簽約' },
  { key: 'active', title: '履約' },
  { key: 'move_out', title: '退租' },
  { key: 'settling', title: '押金結算' },
  { key: 'closed', title: '結案' },
] as const;
const MANAGEMENT_PHASES = [
  { key: 'draft', title: '擬約' },
  { key: 'signing', title: '簽約' },
  { key: 'active', title: '委託中' },
  { key: 'ended', title: '委託結束' },
] as const;

/**
 * 案件詳情的階段進度（#787）。目前狀態之前的階段是 done，目前是 current，之後是 todo。
 * 案件只能從擬約放棄（cases/transitions.ts 的 abandon），所以已放棄的案件停在擬約，標成 error。
 * 委託管理的終止與到期都算「委託結束」。
 */
export function caseLifecycleSteps(kind: 'lease' | 'management', state: CaseState): AsideStep[] {
  const phases: readonly { key: string; title: string }[] = kind === 'management' ? MANAGEMENT_PHASES : LEASE_PHASES;
  const aborted = state === 'aborted';
  const at: string = aborted ? 'draft' : kind === 'management' && (state === 'terminated' || state === 'expired') ? 'ended' : state;
  const current = Math.max(0, phases.findIndex((phase) => phase.key === at));
  const finished = !aborted && current === phases.length - 1 && (state === 'closed' || at === 'ended');
  return phases.map((phase, index) => ({
    key: phase.key,
    title: phase.title,
    state: index < current || (finished && index === current) ? 'done' : index === current ? (aborted ? 'error' : 'current') : 'todo',
  }));
}
