'use client';

import { Alert, App as AntApp, Button, Checkbox, Descriptions, Flex, Typography } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import EmptyState from '@/components/page/EmptyState';
import CardNote from '@/components/page/CardNote';
import SettingsSection from '@/components/page/SettingsSection';
import { hasNoticeVersion } from '@/lib/labels/consent-notice-labels';
import { ownerCaseHref, REQUEST_CASE_LINK_LABEL } from '@/lib/owner-overview-messages';
import { backfillView } from '@/lib/mandate-requests/principal-notice';
import { draftRows, TRANSCRIPT_OUTCOME_TEXT } from '@/lib/mandate-requests/owner-flow-client';
import { canPickUnit, linkExpiredText, type UnitChoice } from '@/lib/mandate-requests/owner-steps';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { canEndRequest, licenseKindTitles, ownerCanWithdraw, ownerClosedByText, OWNER_END_CONFIRM_TEXT } from '@/lib/mandate-requests/view';
import type { OwnerMandateRequest, OwnerUnitOptions } from '@/lib/types';
import { useOwnerRequestFlow } from './flow/useOwnerRequestFlow';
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
  // 狀態與動作在 flow/useOwnerRequestFlow.ts，屋主連結頁的官方版畫面共用同一份；這裡只負責 antd 的畫面與提示
  const flow = useOwnerRequestFlow({ request, options, onChange, canConsent, initialNotice, notify: message });
  const {
    choices, optionsLoading, stepsView, screen, hasDraft, draftConfirmed, waitingForDraft, transcriptPropertyId, showTranscript, step, pickedUnits, togglePicked,
    confirming, confirmed, confirmError, submitting, submitError, submitState, withdrawing, ending, noticeReload, setNoticePhase, refreshRequest, reloadAll,
  } = flow;
  const confirmDraft = flow.confirmDraft;
  const submit = flow.submit;
  const withdraw = flow.withdraw;
  const end = flow.end;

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

  if (screen !== 'fill') {
    if (screen === 'expired') {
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
        {stepsView && <OwnerRequestSteps view={stepsView} />}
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
        <Descriptions size="small" column={1} items={draftRows(draft).map((row) => ({ key: row.key, label: row.label, children: row.value }))} />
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
                onChange={(checked) => togglePicked(choice.unitId, checked)}
              />
            ))}
          </Flex>
        )}
        <CardNote>{UNIT_PICK_NOTE}</CardNote>
      </SettingsSection>
      {submitState.showNotice && (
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
        {submitState.hint && (
          <Typography.Paragraph type="secondary" id="owner-submit-blocked" className={styles.blockedText}>
            {submitState.hint}
          </Typography.Paragraph>
        )}
        <Typography.Text type="secondary">已選 {pickedUnits.length} 個租賃單位</Typography.Text>
        <Flex>
          <Button
            type="primary"
            size="large"
            className={`${styles.submitButton} ${styles.touchTarget}`}
            loading={submitting}
            disabled={submitState.disabled}
            aria-describedby={submitState.hint ? 'owner-submit-blocked' : undefined}
            onClick={() => void submit()}
          >
            送出申請
          </Button>
        </Flex>
      </Flex>
    </Flex>
  );
}
