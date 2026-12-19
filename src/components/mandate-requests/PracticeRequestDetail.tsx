'use client';

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { useState } from 'react';
import { Alert, App as AntApp, Button, Card, Descriptions, Flex, Modal, Radio, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import FocusOnShow from '@/components/page/FocusOnShow';
import DetailPage from '@/components/page/DetailPage';
import NextStep from '@/components/page/NextStep';
import ContractNotice from '@/components/ContractNotice';
import StatusTag from '@/components/StatusTag';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { requestLinkUrl } from '@/lib/mandate-requests/view';
import { draftState, DRAFT_ENTRY_AVAILABLE, DRAFT_STATE_TEXT, managementEntry, showUnitsSection, type DraftFailure } from '@/lib/mandate-requests/practice-detail';
import {
  canEndRequest,
  DECLINE_CONFIRM_TEXT,
  decisionErrorReloads,
  decisionErrorText,
  draftBuildingNo,
  NO_BROKER_HINT,
  NO_MANAGER_HINT,
  ONLY_ADMIN_END_TEXT,
  ONLY_ADMIN_RESPOND_TEXT,
  practiceCanRespond,
  practiceClosedByText,
  practiceDeadlineText,
  practiceMayShowUnits,
  practiceNextStep,
  PRACTICE_END_CONFIRM_TEXT,
} from '@/lib/mandate-requests/view';
import type { MandateManagerCandidate, PracticeMandateRequest, PracticeRequestCase, PracticeRequestPrincipal, PracticeRequestUnitMark } from '@/lib/types';
import { draftNoticeItems, ManagementDraftButton, useManagementDraft } from './DraftContractEntry';
import RequestLinkPanel from './RequestLinkPanel';
import RequestPartiesSection from './RequestPartiesSection';
import RequestUnitsSection from './RequestUnitsSection';
import styles from './mandate-requests.module.css';

// 業者的申請詳情（MIL-206 畫面段，驗收 13；MIL-210 前半與畫面段）。接受之前只顯示種類、狀態、建立與失效的時間、代填的摘要，
// 屋主送出後多顯示租賃單位的數量。
// 不得顯示或暗示連結有沒有被打開：資料段的回應在「沒人打開」「有人打開」「已綁定但沒送出」三種情況逐位元相同，
// 這裡也沒有任何依這些情況而變的欄位或文字。也不顯示其他共有人的名單與人數。
// 待業者接受時，組織管理員在「下一步」看到「接受」與「不接受」。接受要先從候選名單選一位租賃住宅管理人員。
// 接受之後（MIL-210 畫面段）：主要內容是「受託的租賃單位」（名稱、地址、建號、委託人的權利範圍）與「委託人與管理人員」，申請資訊在側欄。
// 擬約入口在「下一步」的主要動作：委託管理申請一顆「擬定委託管理合約」，已有案件時改成「前往案件」；
// 住宅包租申請逐租賃單位一列，入口在「受託的租賃單位」。讀不到委託人（屋主還沒同意資料告知）時擬約停用，viewer 不能擬約也看不到委託人。
// 已接受時，組織管理員另有「結束申請」。其他角色只看到說明。
// 待屋主確認時，admin 與 staff 在「下一步」有「重新產生連結」（GitHub #253）：連結只在產生的當下顯示，弄丟時用它。
// 重新產生後舊連結立刻失效，新連結放在記憶體，只顯示這一次。按鈕只看申請的狀態（待屋主確認），
// 不看屋主有沒有打開或綁定連結，所以畫面不會透露這些。屋主送出後這顆按鈕消失。
// 狀態一律用 API 回傳的 status，這裡不算日期。

export interface PracticeRequestDetailProps {
  request: PracticeMandateRequest;
  /** 目前身分是組織管理員。 */
  isAdmin: boolean;
  /** 接受時能指派的管理人員。 */
  candidates: MandateManagerCandidate[];
  /** 已接受時指派的管理人員姓名。 */
  managerName: string | null;
  /** 身分能擬約（admin、staff）。viewer 看不到擬約按鈕。 */
  canDraft: boolean;
  /** 已接受時指派的管理人員的證號。 */
  managerCertificateNo: string | null;
  /** 每個租賃單位的建號與委託人的權利範圍。 */
  unitMarks: PracticeRequestUnitMark[];
  /** 委託人。viewer 與接受之前是 hidden，讀不到是 unavailable。 */
  principal: PracticeRequestPrincipal;
  /** 業者自己主辦、來源是這份申請的案件。 */
  cases: PracticeRequestCase[];
  /** 身分能重新產生連結（admin、staff，動作 request.reissue_link）。viewer 不放按鈕。預設 false。 */
  canReissueLink?: boolean;
  /** 剛重新產生的連結。元件內的狀態，這裡只給初始值，讓測試與預覽能畫出重新產生之後的畫面。 */
  initialIssued?: IssuedLink;
  /** 擬約失敗。元件內的狀態，這裡只給初始值，讓測試與預覽能畫出失敗之後的畫面。 */
  initialDraftFailure?: DraftFailure;
}

interface ApiResult {
  data?: PracticeMandateRequest;
  error?: string;
  code?: string;
}

interface ReissueResult {
  data?: { id: string; link_path: string; link_expires_at: string };
  error?: string;
  code?: string;
}

/** 重新產生後的新連結。只放記憶體，離開頁面或重新整理就沒有。 */
export interface IssuedLink {
  url: string;
  expiresAt: string;
}

const REISSUE_CONFIRM_TEXT = '重新產生後，舊連結立刻失效。新連結只顯示一次。';
const DRAFT_SECTION_NOTE = '這是你替屋主填的資料。屋主確認前，不算登錄，不佔建號。連結失效、屋主送出或收回後，資料會刪除。';
const REISSUE_HINT_TEXT = '平台沒有保存連結本身，看不到舊連結。手上沒有連結時，請重新產生。';

// antd 的 message 與 modal 要在 App 底下才能用，AppConfigProvider 沒有包，各元件自己包一層（同 OwnerRequestFlow）
export default function PracticeRequestDetail(props: PracticeRequestDetailProps) {
  return (
    <AntApp>
      <PracticeRequestDetailBody {...props} />
    </AntApp>
  );
}

function PracticeRequestDetailBody({
  request: initial,
  isAdmin,
  candidates,
  managerName,
  canDraft,
  managerCertificateNo,
  unitMarks,
  principal,
  cases,
  canReissueLink = false,
  initialIssued,
  initialDraftFailure,
}: PracticeRequestDetailProps) {
  const { message, modal } = AntApp.useApp();
  const router = useRouter();
  const [request, setRequest] = useState(initial);
  const [lastInitial, setLastInitial] = useState(initial);
  if (lastInitial !== initial) {
    setLastInitial(initial);
    setRequest(initial);
  }
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<'accept' | 'decline' | 'end' | null>(null);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedLink | null>(initialIssued ?? null);
  const draft = useManagementDraft(request.id, initialDraftFailure ?? null);
  // 剛重新產生的連結只在待屋主確認時有意義。重新載入後申請離開這個狀態，就不畫新連結的卡片與那個警告，提示框才至多一個。
  const shownIssued = request.status === 'pending_owner' ? issued : null;

  const step = practiceNextStep(request);
  const draftData = request.draft;
  const building = draftBuildingNo(draftData);
  const mayShowUnits = practiceMayShowUnits(request);
  const deadlineText = practiceDeadlineText(request);
  const closedByText = practiceClosedByText(request);
  const canRespond = practiceCanRespond(request);
  const canEnd = canEndRequest(request);
  const noManager = candidates.length === 0;
  // 委託租賃申請指派的是經紀人（經紀業管理條例第 22 條）
  const managerTerm = request.kind === 'letting_mandate' ? '經紀人' : '管理人員';
  // 擬約：狀態對所有種類都一樣（已接受才有）。委託管理申請另有一顆按鈕或已有案件的連結，住宅包租申請的入口在租賃單位列
  const draftInput = { request, canDraft, principal };
  const draftStatus = draftState(draftInput);
  const entry = managementEntry({ ...draftInput, cases });
  const afterAccept = request.accepted_at !== null;
  const showUnits = showUnitsSection(request);
  const showParties = request.status === 'accepted' || request.status === 'completed';

  // 動作成功：更新畫面並請 server component 重新載入。失敗：顯示固定訊息，狀態已改變時重新載入。
  const call = async (action: 'accept' | 'decline' | 'end', body?: unknown): Promise<{ ok: boolean; error?: string }> => {
    setBusy(action);
    try {
      const res = await fetch(`/api/mandate-requests/${encodeURIComponent(request.id)}/${action}`, {
        method: 'POST',
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
      const json = (await res.json().catch(() => ({}))) as ApiResult;
      if (!res.ok || !json.data) {
        if (decisionErrorReloads(json.code)) router.refresh();
        return { ok: false, error: decisionErrorText(json.code, json.error, '操作失敗，請稍後再試') };
      }
      setRequest(json.data);
      router.refresh();
      return { ok: true };
    } catch (error) {
      console.error('申請操作失敗', error);
      return { ok: false, error: '網路發生問題。請檢查連線後再按一次。' };
    } finally {
      setBusy(null);
    }
  };

  const submitAccept = async () => {
    if (!picked) return;
    setAcceptError(null);
    const result = await call('accept', { manager_employment_id: picked });
    if (result.ok) {
      setAcceptOpen(false);
      message.success('申請已接受');
    } else {
      setAcceptError(result.error ?? null);
    }
  };

  const askDecline = () => {
    modal.confirm({
      title: '不接受這份申請？',
      content: DECLINE_CONFIRM_TEXT,
      okText: '不接受',
      okButtonProps: { danger: true },
      cancelText: '先不要',
      onOk: async () => {
        const result = await call('decline');
        if (result.ok) message.success('已回覆：未接受');
        else message.error(result.error);
      },
    });
  };

  // 重新產生連結。失敗時顯示固定訊息。狀態已改變（屋主剛送出、連結剛失效）時重新載入，畫面才不會留著不能按的按鈕。
  const reissueLink = async () => {
    try {
      const res = await fetch(`/api/mandate-requests/${encodeURIComponent(request.id)}/link`, { method: 'POST' });
      const json = (await res.json().catch(() => ({}))) as ReissueResult;
      if (!res.ok || !json.data) {
        if (json.code === 'not_open') router.refresh();
        message.error(json.error ?? '重新產生連結失敗，請稍後再試');
        return;
      }
      setIssued({ url: requestLinkUrl(window.location.origin, json.data.link_path), expiresAt: json.data.link_expires_at });
      router.refresh();
    } catch {
      message.error('網路發生問題。請檢查連線後再按一次。');
    }
  };

  const askReissue = () => {
    modal.confirm({
      title: '重新產生申請連結？',
      content: REISSUE_CONFIRM_TEXT,
      okText: '重新產生連結',
      cancelText: '先不要',
      onOk: reissueLink,
    });
  };

  const askEnd = () => {
    modal.confirm({
      title: '結束這份申請？',
      content: PRACTICE_END_CONFIRM_TEXT,
      okText: '結束申請',
      okButtonProps: { danger: true },
      cancelText: '先不要',
      onOk: async () => {
        const result = await call('end');
        if (result.ok) message.success('申請已結束');
        else message.error(result.error);
      },
    });
  };

  const mayReissue = canReissueLink && request.status === 'pending_owner';
  const hasDraftButton = entry.caseId !== null || (DRAFT_ENTRY_AVAILABLE && (entry.state === 'ready' || entry.state === 'principal_unavailable'));
  // 主要按鈕至多一顆：剛重新產生時，「複製連結」是 primary，這裡的「重新產生連結」改 default。
  // 「接受」與「不接受」是決策，兩顆都 default（不替使用者預設答案）。
  const actions = mayReissue ? (
    <Button type={shownIssued ? 'default' : 'primary'} onClick={askReissue}>
      重新產生連結
    </Button>
  ) : isAdmin && canRespond ? (
      <>
        <Button
          disabled={noManager || busy !== null}
          onClick={() => {
            setPicked(null);
            setAcceptError(null);
            setAcceptOpen(true);
          }}
        >
          接受
        </Button>
        <Button disabled={busy !== null} onClick={askDecline}>
          不接受
        </Button>
      </>
    ) : hasDraftButton || (isAdmin && canEnd) ? (
      <>
        <ManagementDraftButton entry={entry} draft={draft} />
        {isAdmin && canEnd && (
          <Button danger disabled={busy !== null} onClick={askEnd}>
            結束申請
          </Button>
        )}
      </>
    ) : undefined;

  // 「下一步」下方的說明：擬約停用或不能擬約的原因、擬約失敗、非管理員的說明。
  // 提示框至多一個。頁首下只有「舊連結已失效」（剛重新產生連結、待屋主確認時）。
  // 「下一步」內有沒有管理人員、擬約停用的原因、擬約失敗三種：沒有管理人員單獨出現，後兩者合併進同一個 ContractNotice。
  // 頁首下那個與「下一步」內的提示框不會同時出現（狀態不同）。
  const draftNote = draftStatus === 'none' || draftStatus === 'ready' ? null : DRAFT_STATE_TEXT[draftStatus];
  const nextStepNote = (() => {
    if (mayReissue) return <Typography.Text type="secondary">{REISSUE_HINT_TEXT}</Typography.Text>;
    if (!isAdmin && canRespond) return <Typography.Text type="secondary">{ONLY_ADMIN_RESPOND_TEXT}</Typography.Text>;
    if (isAdmin && canRespond && noManager) {
      return (
        <ContractNotice
          items={[
            {
              key: 'no-manager',
              type: 'warning',
              title: request.kind === 'letting_mandate' ? NO_BROKER_HINT : NO_MANAGER_HINT,
              body: null,
              action: (
                <Button size="small" href="/practice">
                  前往執業主體
                </Button>
              ),
            },
          ]}
        />
      );
    }
    if (!canEnd && !draftNote && !draft.failure) return undefined;
    const noticeItems = draftNoticeItems(draftStatus === 'no_permission' ? null : draftNote, draft.failure);
    return (
      <Flex vertical gap="small">
        {draftNote && draftStatus === 'no_permission' && <Typography.Text type="secondary">{draftNote}</Typography.Text>}
        {!isAdmin && canEnd && <Typography.Text type="secondary">{ONLY_ADMIN_END_TEXT}</Typography.Text>}
        {noticeItems.length > 0 && (
          <FocusOnShow trigger={draft.failure}>
            <ContractNotice items={noticeItems} />
          </FocusOnShow>
        )}
      </Flex>
    );
  })();

  // 申請資訊：接受之前在右側欄，左邊是代填資料。接受之後在右側欄，左邊是受託的租賃單位與委託人。
  const info = (
    <Card size="small" title="申請資訊">
      <Descriptions
        size="small"
        column={1}
        items={[
          { key: 'kind', label: '申請的種類', children: request.kind_label },
          { key: 'created', label: '建立時間', children: formatTaipeiDateTime(request.created_at) },
          ...(deadlineText
            ? [
                {
                  key: 'deadline',
                  label: request.status === 'pending_practice' ? '業者回覆的期限' : request.status === 'accepted' ? '送出合約的期限' : '連結失效時間',
                  children: deadlineText,
                },
              ]
            : []),
          ...(request.submitted_at ? [{ key: 'submitted', label: '屋主送出時間', children: formatTaipeiDateTime(request.submitted_at) }] : []),
          ...(request.withdrawn_at ? [{ key: 'withdrawn', label: '屋主收回時間', children: formatTaipeiDateTime(request.withdrawn_at) }] : []),
          ...(request.accepted_at ? [{ key: 'accepted', label: '接受時間', children: formatTaipeiDateTime(request.accepted_at) }] : []),
          ...(request.accepted_at && !showParties ? [{ key: 'manager', label: `指派的${managerTerm}`, children: managerName ?? '—' }] : []),
          ...(request.status === 'declined' && request.closed_at ? [{ key: 'declined', label: '未接受時間', children: formatTaipeiDateTime(request.closed_at) }] : []),
          ...(request.status === 'ended' && request.closed_at
            ? [{ key: 'ended', label: '結束時間', children: closedByText ? `${formatTaipeiDateTime(request.closed_at)}，${closedByText}` : formatTaipeiDateTime(request.closed_at) }]
            : []),
          ...(request.unit_count !== null && mayShowUnits ? [{ key: 'units', label: '租賃單位', children: `${request.unit_count} 個` }] : []),
        ]}
      />
    </Card>
  );

  // 說明含隱私與法律效果的事實（不算登錄、不佔建號、資料刪除的時機），從標題下移到卡片內容之後，原文不改
  const draftSection = (
    <Card size="small" title="代填的物件資料">
      <Flex vertical gap="middle">
        {draftData ? (
          <Descriptions
            size="small"
            column={1}
            items={[
              { key: 'name', label: '物件名稱', children: draftData.name },
              { key: 'address', label: '地址', children: draftData.address },
              ...(building ? [{ key: 'building', label: '建號', children: building }] : []),
              { key: 'transcript', label: '代傳的謄本', children: request.transcript_file_name ?? '沒有代傳' },
            ]}
          />
        ) : (
          <span>{request.status === 'pending_owner' ? '沒有代填資料。屋主會從自己已登錄的租賃單位選。' : '沒有代填資料，或資料已刪除。'}</span>
        )}
        <Typography.Text type="secondary">{DRAFT_SECTION_NOTE}</Typography.Text>
      </Flex>
    </Card>
  );

  // 主要內容：接受之前是代填資料。接受之後是受託的租賃單位與委託人。接受後沒有任何區塊可放時（已結束、已失效），申請資訊占滿寬度
  const mainSections = afterAccept ? (
    <>
      {showUnits && <RequestUnitsSection request={request} marks={unitMarks} cases={cases} canDraft={canDraft} principal={principal} draft={draft} />}
      {showParties && <RequestPartiesSection principal={principal} managerTerm={managerTerm} managerName={managerName} managerCertificateNo={managerCertificateNo} />}
    </>
  ) : (
    draftSection
  );
  const hasMain = !afterAccept || showUnits || showParties;

  return (
    <>
      <DetailPage
        header={{
          title: request.kind_label,
          tag: <StatusTag kind="mandateRequest" value={request.status} />,
          back: { href: '/requests', label: backTo(NAV_LABEL.requests) },
        }}
        notices={
          shownIssued ? (
            <Alert
              type="warning"
              showIcon
              title="舊連結已失效。新連結只顯示這一次"
              description="離開這一頁後不能再顯示連結。平台不寄信，請自己把連結或 QR code 交給屋主。"
            />
          ) : undefined
        }
        nextStep={
          <NextStep headline={step.headline} owner={step.owner} detail={step.detail} tone={step.tone} actions={actions}>
            {nextStepNote}
          </NextStep>
        }
        aside={hasMain ? info : null}
      >
        {shownIssued && (
          <Card size="small" title="給屋主的新連結">
            <RequestLinkPanel url={shownIssued.url} kindLabel={request.kind_label} deadline={shownIssued.expiresAt} hasDraft={request.draft !== null} />
          </Card>
        )}
        {hasMain ? mainSections : info}
      </DetailPage>
      <Modal
        title={`接受申請並指派${managerTerm}`}
        open={acceptOpen}
        onCancel={() => busy === null && setAcceptOpen(false)}
        okText="接受申請"
        cancelText="先不要"
        okButtonProps={{ disabled: picked === null }}
        confirmLoading={busy === 'accept'}
        onOk={() => void submitAccept()}
        destroyOnHidden
      >
        <Flex vertical gap="middle">
          <Typography.Text type="secondary">{`接受時必須指派一位${request.kind === 'letting_mandate' ? managerTerm : '租賃住宅管理人員'}。這個人由你的組織負責這份申請。`}</Typography.Text>
          <Radio.Group
            value={picked}
            onChange={(e) => setPicked(e.target.value as string)}
            aria-label={managerTerm}
            disabled={busy === 'accept'}
            className={styles.managerGroup}
          >
            <Flex vertical gap="small">
              {candidates.map((candidate) => (
                <Radio key={candidate.employment_id} value={candidate.employment_id} className={styles.managerOption}>
                  {candidate.display_name}
                </Radio>
              ))}
            </Flex>
          </Radio.Group>
          {acceptError && <Alert type="error" showIcon title={acceptError} />}
        </Flex>
      </Modal>
    </>
  );
}
