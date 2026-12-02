'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App as AntApp, Button, Checkbox, Descriptions, Flex, Typography } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import EmptyState from '@/components/page/EmptyState';
import CardNote from '@/components/page/CardNote';
import SettingsSection from '@/components/page/SettingsSection';
import { NOTICE_STALE_TEXT, hasNoticeVersion, isNoticeStale } from '@/lib/labels/consent-notice-labels';
import { ownerCaseHref, REQUEST_CASE_LINK_LABEL } from '@/lib/owner-overview-messages';
import { PROPERTY_NOT_ESTABLISHED_MESSAGE } from '@/lib/mandate-requests/messages';
import {
  backfillView,
  noticeAllowsSubmit,
  principalNoticeRequired,
  submitNoticeHint,
  submitNoticePhase,
  type SubmitNoticePhase,
} from '@/lib/mandate-requests/principal-notice';
import {
  canPickUnit,
  linkExpiredText,
  ownerEffectiveStep,
  ownerSteps,
  propertyIdOfUnit,
  submitBlockedText,
  unitChoices,
  type UnitChoice,
} from '@/lib/mandate-requests/owner-steps';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import {
  canEndRequest,
  decisionErrorReloads,
  decisionErrorText,
  draftBuildingNo,
  licenseKindTitles,
  ownerCanWithdraw,
  ownerClosedByText,
  OWNER_END_CONFIRM_TEXT,
} from '@/lib/mandate-requests/view';
import type { MandateRequestDraft, OwnerMandateRequest, OwnerUnitOptions } from '@/lib/types';
import OwnerRequestSteps from './OwnerRequestSteps';
import PrincipalNoticeBlock, { BackfillNotice, type PrincipalNoticeBlockProps } from './PrincipalNoticeBlock';
import OwnerTranscriptStep from './OwnerTranscriptStep';
import styles from './mandate-requests.module.css';

// 屋主確認與送出申請（MIL-206 畫面段，驗收 8、9、10、11、12、14）。
// 兩個地方用它：登入前的連結頁登入並綁定之後（/request/<碼>，沒有側欄，手機掃 QR code 進來），
// 與後台的申請詳情（/requests/<id>）。兩處顯示同一份內容。
// 流程（MIL-224）：三個步驟。登錄物件並交謄本（確認業者代填的資料、上傳謄本）、平台核對、送出申請（勾選租賃單位，多選）。
// 物件成立才能送出。選單用 GET /api/mandate-requests/unit-options，只有已成立物件的租賃單位能選，其餘列出並說明原因。
// 送出後、業者接受前，能收回。
// 狀態一律用 API 回傳的 status，這裡不算日期。租賃單位被佔用時，只顯示伺服端的固定訊息，不提任何業者。
// 申請送出者資料告知（MIL-210 畫面段）：送出步驟在租賃單位清單與「送出申請」之間顯示告知全文，同意之後才能送出。
// 送出得到 409 principal_notice_required 時，重新讀告知狀態並顯示告知區塊。舊的申請已送出而申請上沒有告知版本時，
// 在內容最上方補同意（只有送出者有按鈕）。viewer 只看到說明。

export interface OwnerRequestFlowProps {
  request: OwnerMandateRequest;
  /** 租賃單位的選單與每個單位的狀態（MIL-224）。null 表示還沒載入，元件自己讀 GET /api/mandate-requests/unit-options。 */
  options: OwnerUnitOptions | null;
  /** 申請的內容改變後呼叫（確認代填資料、送出、收回），父層更新畫面。 */
  onChange: (request: OwnerMandateRequest) => void;
  /** 送出後的摘要要不要列出業者的名稱、統編與業別。詳情頁的側欄已經列了，傳 false。 */
  showPractice?: boolean;
  /** 身分能結束已接受的申請（admin 與 staff）。預設 true，伺服端仍會檢查。 */
  canEnd?: boolean;
  /** 身分能對告知表態（admin 與 staff，動作 request.submit）。預設 true，伺服端仍會檢查。viewer 傳 false，只看到說明。 */
  canConsent?: boolean;
  /** 業者建立的委託管理案件的 ID（MIL-252）。有值時，送出後的內容下方顯示「前往案件」，連到屋主的案件頁。 */
  caseId?: string | null;
  /** 告知的初始狀態，給伺服器端渲染與測試。沒有時，掛載後自己讀。 */
  initialNotice?: PrincipalNoticeBlockProps['initial'];
}

interface ApiError {
  error?: string;
  code?: string;
}

type TranscriptOutcome = 'forwarded' | 'not_forwarded' | 'declined' | 'none';

interface ConfirmedInfo {
  existing: boolean;
  transcript: TranscriptOutcome;
}

const TRANSCRIPT_OUTCOME_TEXT: Record<TranscriptOutcome, string | null> = {
  forwarded: '業者代傳的謄本已轉成你的謄本，送平台核對。核對完成後，會用站內通知告訴你。',
  not_forwarded: '業者代傳的謄本沒有轉入。需要核對時，請自己上傳謄本。',
  declined: '你選了不同意，謄本不會轉給平台。需要核對時，請自己上傳謄本。',
  none: null,
};

/** 屋主的租賃單位選單與狀態。讀不到時回 null，選單維持目前的內容，使用者重新整理頁面即可。 */
async function fetchUnitOptions(): Promise<OwnerUnitOptions | null> {
  try {
    const res = await fetch('/api/mandate-requests/unit-options');
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: OwnerUnitOptions };
    return json.data ?? null;
  } catch {
    return null;
  }
}

function draftItems(draft: MandateRequestDraft) {
  const building = draftBuildingNo(draft);
  const items: Array<{ key: string; label: string; children: string }> = [
    { key: 'name', label: '物件名稱', children: draft.name },
    { key: 'address', label: '地址', children: draft.address },
  ];
  if (building) items.push({ key: 'building', label: '建號', children: building });
  if (draft.type) items.push({ key: 'type', label: '型態', children: draft.type });
  if (draft.size != null) items.push({ key: 'size', label: '坪數', children: `${draft.size} 坪` });
  if (draft.default_rent != null) items.push({ key: 'rent', label: '預設租金', children: `${draft.default_rent.toLocaleString('zh-TW')} 元/月` });
  if (draft.note) items.push({ key: 'note', label: '備註', children: draft.note });
  return items;
}

function UnitRow({ choice, checked, disabled, onChange }: { choice: UnitChoice; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  const pickable = canPickUnit(choice);
  const description = (
    <Flex vertical gap="var(--space-xxs)" className={styles.wrap}>
      <Typography.Text strong>{choice.name}</Typography.Text>
      <Typography.Text type="secondary">
        {choice.kindText}，{choice.address}
      </Typography.Text>
      {choice.displayCode && (
        <Typography.Text type="secondary" className="type-caption">
          顯示編碼 {choice.displayCode}
        </Typography.Text>
      )}
    </Flex>
  );
  if (!pickable) {
    // 不能選的單位仍列出。核取方塊停用，名稱是它的標籤，原因用 aria-describedby 關聯，讀得到也看得到
    const reasonId = `unit-reason-${choice.unitId}`;
    return (
      <div className={styles.unitDisabled}>
        <Flex vertical gap="var(--space-xs)" className={styles.wrap}>
          <Checkbox checked={false} disabled aria-describedby={choice.reason ? reasonId : undefined}>
            {description}
          </Checkbox>
          {choice.reason && (
            <Typography.Text id={reasonId} className={styles.reason}>
              {choice.reason}
            </Typography.Text>
          )}
          {choice.needsAction && (
            <Link href={`/registrations/${encodeURIComponent(choice.propertyId)}`} className={styles.touchTarget}>
              前往登錄申請
            </Link>
          )}
        </Flex>
      </div>
    );
  }
  // 整列是原生的 label 加核取方塊：整列都能按，鍵盤與讀屏有語意。名稱就是看得見的文字
  return (
    <Checkbox className={checked ? styles.unitSelected : styles.unit} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)}>
      {description}
    </Checkbox>
  );
}

/** 代填資料的登錄效力。含法律效果，原文不改。 */
const DRAFT_NOTE = '確認後，這份資料成為你的登錄申請。平台核對謄本通過後，物件才成立。確認前，這些資料不算登錄。';

/** 選租賃單位的資格與可見性。含隱私，原文不改。 */
const UNIT_PICK_NOTE = '只有物件已成立的租賃單位能選，一次能選多個。送出前，業者看不到你選的租賃單位。';

// antd 的 message 與 modal 要在 App 底下才能用，各元件自己包一層（同 PropertyList、ContractList）
export default function OwnerRequestFlow(props: OwnerRequestFlowProps) {
  return (
    <AntApp>
      <OwnerRequestFlowBody {...props} />
    </AntApp>
  );
}

function OwnerRequestFlowBody({ request, options, onChange, showPractice = true, canEnd = true, canConsent = true, caseId = null, initialNotice }: OwnerRequestFlowProps) {
  const { message, modal } = AntApp.useApp();
  const router = useRouter();
  // 自己讀到的選單記著它是對照哪一份 props 讀的。父層重新載入、傳進新的 options 後，改用新的
  const [fetched, setFetched] = useState<{ source: OwnerUnitOptions | null; value: OwnerUnitOptions } | null>(null);
  const [picked, setPicked] = useState<string[]>(() => (request.confirmed_unit_id ? [request.confirmed_unit_id] : []));
  const [confirming, setConfirming] = useState<'agree' | 'decline' | null>(null);
  const [confirmed, setConfirmed] = useState<ConfirmedInfo | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [ending, setEnding] = useState(false);
  const [noticePhase, setNoticePhase] = useState<SubmitNoticePhase>(() =>
    submitNoticePhase({ canConsent, state: initialNotice?.state ?? null, loadFailed: false, answer: initialNotice?.answer ?? 'none' }),
  );
  // 加一就讓告知區塊重新讀告知狀態（送出得到 409 時）
  const [noticeReload, setNoticeReload] = useState(0);

  const loadOptions = useCallback(async () => {
    const next = await fetchUnitOptions();
    if (next) setFetched({ source: options, value: next });
  }, [options]);

  // 父層沒給選單時（登入前連結頁綁定之後），自己讀一次
  useEffect(() => {
    if (options !== null) return;
    let cancelled = false;
    void fetchUnitOptions().then((next) => {
      if (!cancelled && next) setFetched({ source: null, value: next });
    });
    return () => {
      cancelled = true;
    };
  }, [options]);

  const current = fetched && fetched.source === options ? fetched.value : options;
  const states = current?.states ?? null;
  const choices = useMemo(() => (current ? unitChoices(current.groups, current.states) : []), [current]);
  const optionsLoading = current === null;
  const step = ownerEffectiveStep(request, states);
  const stepsView = ownerSteps(request, states);
  const pickableIds = useMemo(() => new Set(choices.filter(canPickUnit).map((choice) => choice.unitId)), [choices]);
  // 只有能送出的租賃單位算已選。選單重新載入後，不能選的單位自動退出
  const pickedUnits = picked.filter((id) => pickableIds.has(id));
  const pending = request.status === 'pending_owner';
  const hasDraft = request.draft !== null;
  const draftConfirmed = request.confirmed_unit_id !== null || confirmed !== null;
  const transcriptPropertyId = current ? propertyIdOfUnit(current.groups, request.confirmed_unit_id) : null;
  const showTranscript = pending && transcriptPropertyId !== null && (step === 'confirmed_awaiting_transcript' || step === 'under_review' || step === 'not_passed');

  const refreshRequest = async () => {
    const res = await fetch(`/api/mandate-requests/${encodeURIComponent(request.id)}`);
    if (!res.ok) return;
    const json = (await res.json()) as { data?: OwnerMandateRequest };
    if (json.data) onChange(json.data);
  };

  const reloadAll = () => Promise.all([loadOptions(), refreshRequest()]);

  const confirmDraft = async (consent: 'agree' | 'decline') => {
    // 送出的版本是畫面顯示的那份告知的版本（MIL-262）。沒有告知版本時不送
    const version = request.consent_notice?.version;
    if (!hasNoticeVersion(version)) return;
    setConfirming(consent);
    setConfirmError(null);
    try {
      const res = await fetch(`/api/mandate-requests/${encodeURIComponent(request.id)}/confirm-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ consent, version }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: { rental_unit_id?: string; existing?: boolean; already_confirmed?: boolean; transcript?: TranscriptOutcome };
      } & ApiError;
      if (isNoticeStale(res.status, json)) {
        // 告知已更新：重新讀申請，畫面換成新的告知，再顯示固定文字。不自動重送
        await refreshRequest();
        setConfirmError(NOTICE_STALE_TEXT);
        return;
      }
      if (!res.ok || !json.data) {
        setConfirmError(`${json.error ?? '確認失敗'}。請稍後再按一次。`);
        return;
      }
      const unitId = json.data.rental_unit_id;
      if (unitId) setPicked((previous) => (previous.includes(unitId) ? previous : [...previous, unitId]));
      setConfirmed({ existing: json.data.existing === true, transcript: json.data.transcript ?? 'none' });
      await reloadAll();
    } catch (error) {
      console.error('申請操作失敗', error);
      setConfirmError('網路發生問題。請檢查連線後再按一次。');
    } finally {
      setConfirming(null);
    }
  };

  const submit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch(`/api/mandate-requests/${encodeURIComponent(request.id)}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ unit_ids: pickedUnits }),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: OwnerMandateRequest } & ApiError;
      if (!res.ok || !json.data) {
        if (principalNoticeRequired(json.code)) {
          // 別的視窗改過告知的同意：顯示伺服端的固定訊息，重新讀告知狀態並顯示告知區塊
          setSubmitError(`${json.error ?? '送出失敗'}。`);
          setNoticeReload((key) => key + 1);
          return;
        }
        if (json.code === 'property_not_established') {
          // 物件還沒成立（例如核對在別的視窗被撤銷）：顯示固定訊息，重讀進度與選單，已選的單位清掉
          setSubmitError(`${json.error ?? PROPERTY_NOT_ESTABLISHED_MESSAGE}。`);
          setPicked([]);
          await reloadAll();
          return;
        }
        setSubmitError(`${json.error ?? '送出失敗'}。`);
        return;
      }
      message.success('申請已送出');
      onChange(json.data);
    } catch (error) {
      console.error('申請操作失敗', error);
      setSubmitError('網路發生問題。請檢查連線後再按一次。');
    } finally {
      setSubmitting(false);
    }
  };

  const withdraw = async () => {
    setWithdrawing(true);
    try {
      const res = await fetch(`/api/mandate-requests/${encodeURIComponent(request.id)}/withdraw`, { method: 'POST' });
      const json = (await res.json().catch(() => ({}))) as { data?: OwnerMandateRequest } & ApiError;
      if (!res.ok || !json.data) {
        message.error(`${json.error ?? '收回失敗'}。`);
        return;
      }
      message.success('申請已收回');
      onChange(json.data);
    } catch (error) {
      console.error('申請操作失敗', error);
      message.error('網路發生問題。請檢查連線後再按一次。');
    } finally {
      setWithdrawing(false);
    }
  };

  const askWithdraw = () => {
    modal.confirm({
      title: '收回這份申請？',
      content: '收回後，業者會收到通知。這份申請不能恢復，需要時請向業者索取新的連結。',
      okText: '收回申請',
      okButtonProps: { danger: true },
      cancelText: '先不要',
      onOk: () => withdraw(),
    });
  };

  const end = async () => {
    setEnding(true);
    try {
      const res = await fetch(`/api/mandate-requests/${encodeURIComponent(request.id)}/end`, { method: 'POST' });
      const json = (await res.json().catch(() => ({}))) as { data?: OwnerMandateRequest } & ApiError;
      if (!res.ok || !json.data) {
        message.error(decisionErrorText(json.code, json.error, '結束失敗'));
        if (decisionErrorReloads(json.code)) await refreshRequest();
        return;
      }
      message.success('申請已結束');
      onChange(json.data);
    } catch (error) {
      console.error('申請操作失敗', error);
      message.error('網路發生問題。請檢查連線後再按一次。');
    } finally {
      setEnding(false);
    }
  };

  const askEnd = () => {
    modal.confirm({
      title: '結束這份申請？',
      content: OWNER_END_CONFIRM_TEXT,
      okText: '結束申請',
      okButtonProps: { danger: true },
      cancelText: '先不要',
      onOk: () => end(),
    });
  };

  if (!pending) {
    if (request.status === 'expired') {
      // 連結過期：申請不再往下走。屋主自己的物件與登錄申請都還在（MIL-224）
      const text = linkExpiredText(choices.length > 0);
      return <Alert type="warning" showIcon title={text.title} description={text.description} />;
    }
    const submittedUnits = choices.filter((o) => request.unit_ids.includes(o.unitId));
    const backfill = backfillView(request, canConsent);
    return (
      <Flex vertical gap="large">
        {backfill === 'ask' && (
          <PrincipalNoticeBlock mode="backfill" requestId={request.id} requestStatus={request.status} canConsent={canConsent} initial={initialNotice} onRecorded={() => void refreshRequest()} />
        )}
        {(backfill === 'not_submitter' || backfill === 'viewer') && <BackfillNotice view={backfill} />}
        {stepsView && request.status === 'pending_practice' && <OwnerRequestSteps view={stepsView} />}
        <SettingsSection title="申請內容">
          <Descriptions
            size="small"
            column={1}
            items={[
              ...(showPractice
                ? [
                    { key: 'practice', label: '業者', children: request.practice.name },
                    { key: 'tax', label: '統編', children: request.practice.tax_id },
                    { key: 'kinds', label: '已驗證的業別', children: licenseKindTitles(request.practice.verified_kinds).join('、') || '—' },
                  ]
                : []),
              { key: 'kind', label: '申請的種類', children: request.kind_label },
              { key: 'submitted', label: '送出時間', children: formatTaipeiDateTime(request.submitted_at) },
              ...(request.withdrawn_at ? [{ key: 'withdrawn', label: '收回時間', children: formatTaipeiDateTime(request.withdrawn_at) }] : []),
              ...(request.accepted_at ? [{ key: 'accepted', label: '接受時間', children: formatTaipeiDateTime(request.accepted_at) }] : []),
              ...(request.status === 'declined' && request.closed_at ? [{ key: 'declined', label: '未接受時間', children: formatTaipeiDateTime(request.closed_at) }] : []),
              ...(request.status === 'ended' && request.closed_at
                ? [{ key: 'ended', label: '結束時間', children: `${formatTaipeiDateTime(request.closed_at)}，${ownerClosedByText(request) ?? ''}` }]
                : []),
              ...(request.status === 'pending_practice' && request.deadline ? [{ key: 'deadline', label: '業者回覆的期限', children: formatTaipeiDateTime(request.deadline) }] : []),
              {
                key: 'units',
                label: '租賃單位',
                children:
                  submittedUnits.length > 0 ? (
                    <Flex vertical gap="var(--space-xxs)">
                      {submittedUnits.map((o) => (
                        <span key={o.unitId}>
                          {o.name}（{o.kindText}）
                        </span>
                      ))}
                    </Flex>
                  ) : (
                    `${request.unit_ids.length} 個`
                  ),
              },
            ]}
          />
        </SettingsSection>
        {caseId && (
          <Flex vertical gap="small">
            <Typography.Text type="secondary">業者已建立委託管理案件。要填寫自己的資料、查看狀態或終止委託，請前往案件。</Typography.Text>
            <Flex>
              <Link href={ownerCaseHref(caseId)} className={styles.touchTarget}>
                {REQUEST_CASE_LINK_LABEL}
              </Link>
            </Flex>
          </Flex>
        )}
        {ownerCanWithdraw(request) && (
          <Flex vertical gap="small">
            <Typography.Text type="secondary">業者接受前，你能收回申請。</Typography.Text>
            <Flex>
              <Button danger size="large" className={styles.touchTarget} loading={withdrawing} onClick={askWithdraw}>
                收回申請
              </Button>
            </Flex>
          </Flex>
        )}
        {canEndRequest(request) && canEnd && (
          <Flex vertical gap="small">
            <Flex>
              <Button danger size="large" className={styles.touchTarget} loading={ending} onClick={askEnd}>
                結束申請
              </Button>
            </Flex>
          </Flex>
        )}
      </Flex>
    );
  }

  const draft = request.draft;
  const notice = request.consent_notice;
  const draftSection =
    hasDraft && draft ? (
      <SettingsSection title="業者代填的物件資料">
        <Descriptions size="small" column={1} items={draftItems(draft)} />
        <CardNote>{DRAFT_NOTE}</CardNote>
        {draftConfirmed ? (
          <Alert
            type="success"
            showIcon
            title="已確認，登錄申請已建立在你的帳號"
            description={
              <Flex vertical gap="var(--space-xxs)">
                {confirmed?.existing && <span>你已登錄過同一個建號，已使用既有的物件。</span>}
                {confirmed && TRANSCRIPT_OUTCOME_TEXT[confirmed.transcript] && <span>{TRANSCRIPT_OUTCOME_TEXT[confirmed.transcript]}</span>}
              </Flex>
            }
          />
        ) : (
          <Flex vertical gap="middle">
            {notice && (
              <Flex vertical gap="small">
                <h3 className="type-section-title">{notice.title}</h3>
                <Typography.Paragraph className={styles.noticeText}>{notice.text}</Typography.Paragraph>
                <Typography.Text type="secondary">
                  {request.has_transcript
                    ? '業者代傳了這個物件的謄本。你同意後，平台才把謄本轉成你的謄本送核對。你不同意時，仍能確認資料，核對時要自己上傳謄本。'
                    : '業者沒有代傳謄本。你仍能先決定是否同意，之後上傳謄本時會用到。你不同意時，仍能確認資料。'}
                </Typography.Text>
              </Flex>
            )}
            {confirmError && <Alert type="error" showIcon title={confirmError} />}
            <Flex gap="small" wrap>
              <Button size="large" className={styles.touchTarget} loading={confirming === 'agree'} disabled={confirming !== null || !hasNoticeVersion(notice?.version)} onClick={() => void confirmDraft('agree')}>
                同意並確認資料
              </Button>
              <Button size="large" className={styles.touchTarget} loading={confirming === 'decline'} disabled={confirming !== null || !hasNoticeVersion(notice?.version)} onClick={() => void confirmDraft('decline')}>
                不同意，仍確認資料
              </Button>
            </Flex>
          </Flex>
        )}
      </SettingsSection>
    ) : null;

  const blockedText = pickedUnits.length === 0 ? submitBlockedText(step) : null;
  const waitingForDraft = hasDraft && !draftConfirmed;
  // 送出步驟才要告知。同意之後才能送出
  const showNotice = step === 'ready_to_submit' || pickedUnits.length > 0;
  const noticeHint = showNotice ? submitNoticeHint(noticePhase) : null;
  const submitHint = blockedText ?? noticeHint;
  const submitDisabled = pickedUnits.length === 0 || (showNotice && !noticeAllowsSubmit(noticePhase));

  return (
    <Flex vertical gap="large">
      {stepsView && <OwnerRequestSteps view={stepsView} />}
      {draftSection}
      {showTranscript && step && transcriptPropertyId && (
        <OwnerTranscriptStep propertyId={transcriptPropertyId} step={step} onChanged={() => void reloadAll()} />
      )}
      <SettingsSection title="選擇要交出的租賃單位">
        {choices.length === 0 ? (
          <EmptyState
            description={
              optionsLoading
                ? '載入中'
                : waitingForDraft
                  ? '你還沒有登錄的租賃單位。確認上面的代填資料後，登錄申請會出現在這裡。'
                  : '你還沒有登錄的租賃單位。請先登錄物件，再回到這份申請。'
            }
            action={!optionsLoading && !waitingForDraft ? <Button className={styles.touchTarget} onClick={() => router.push('/properties')}>前往物件列表</Button> : undefined}
          />
        ) : (
          <Flex vertical gap="small" role="group" aria-label="租賃單位">
            {choices.map((choice) => (
              <UnitRow
                key={choice.unitId}
                choice={choice}
                checked={pickedUnits.includes(choice.unitId)}
                disabled={submitting}
                onChange={(checked) => setPicked((previous) => (checked ? [...previous, choice.unitId] : previous.filter((id) => id !== choice.unitId)))}
              />
            ))}
          </Flex>
        )}
        <CardNote>{UNIT_PICK_NOTE}</CardNote>
      </SettingsSection>
      {showNotice && (
        <PrincipalNoticeBlock
          mode="submit"
          requestId={request.id}
          canConsent={canConsent}
          reloadKey={noticeReload}
          initial={initialNotice}
          onPhaseChange={setNoticePhase}
        />
      )}
      <Flex vertical gap="small">
        {waitingForDraft && <Alert type="warning" showIcon title="你還沒確認業者代填的資料。直接送出時，代填的資料會被刪除，不會登錄。" />}
        {submitError && <Alert type="error" showIcon title={submitError} role="alert" />}
        {submitHint && (
          <Typography.Paragraph type="secondary" id="owner-submit-blocked" className={styles.blockedText}>
            {submitHint}
          </Typography.Paragraph>
        )}
        <Typography.Text type="secondary">已選 {pickedUnits.length} 個租賃單位</Typography.Text>
        <Flex>
          <Button
            type="primary"
            size="large"
            className={`${styles.submitButton} ${styles.touchTarget}`}
            loading={submitting}
            disabled={submitDisabled}
            aria-describedby={submitHint ? 'owner-submit-blocked' : undefined}
            onClick={() => void submit()}
          >
            送出申請
          </Button>
        </Flex>
      </Flex>
    </Flex>
  );
}
