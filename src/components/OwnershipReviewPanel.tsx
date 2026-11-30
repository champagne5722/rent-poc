'use client';

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { useMemo, useRef, useState } from 'react';
import { Alert, App as AntApp, Button, Card, Descriptions, Flex, Form, Input, Radio, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import EmptyState from '@/components/page/EmptyState';
import DetailPage from '@/components/page/DetailPage';
import NextStep from '@/components/page/NextStep';
import StatusTag from '@/components/StatusTag';
import { shortUlid } from '@/lib/pg/ulid';
import { formatFileSize, formatTaipeiDate, formatTaipeiDateTime } from '@/lib/ownership/format';
import { HOLDER_MASKED_MAX, REASON_MAX, validateCheckForm } from '@/lib/ownership/forms';
import { HELD_MESSAGE, mismatchMessages } from '@/lib/ownership/messages';
import { documentCheckResult, ownershipItemStatus } from '@/lib/ownership/review-status';
import { buildDecisionCore, confirmDecision, fetchPreview, type ApiFailure, type DecisionCore } from '@/lib/ownership/decision-flow';
import { OUTCOME_CHANGED_MESSAGE, type OutcomePreviewView } from '@/lib/ownership/outcome-display';
import {
  decisionFieldVisibility,
  errorsByField,
  initialRosterForm,
  validateRosterForm,
  type RosterFormError,
  type RosterFormState,
} from '@/lib/ownership/roster-form';
import { formatWaiting, queueTypeLabel } from '@/lib/practice-entities/display';
import { statusPresentation } from '@/lib/status-presentation';
import type { OwnershipReviewDetail } from '@/lib/ownership/desk';
import { REKEY_DESK_TITLE, REKEY_NEXT_STEP, rekeyResolution } from '@/lib/ownership/rekey-display';
import type { AnchorRekeyReview, OwnershipConflictView } from '@/lib/types';
import ConflictCase from './ownership/conflict/ConflictCase';
import OutcomeConfirmModal from './ownership/OutcomeConfirm';
import RekeyReview from './ownership/RekeyReview';
import RosterEditor, { focusRosterField } from './ownership/RosterEditor';
import RosterReview from './ownership/RosterReview';
import { trustDescriptionItems } from './ownership/trust';
import shared from './ownership/shared.module.css';
import styles from './OwnershipReviewPanel.module.css';

// 審核台的出租權源核對面板（MIL-201，ADR-0026 決議 7，ADR-0028 決議 3）。
// 並排顯示登錄方填的建號與使用者送的謄本資料，營運者分別判定「建號是否與謄本相符」與「登記名義人是否與主張的所有權人相符」。
// 謄本原檔在這裡開啟，每次開啟都寫稽核事件。判定送出後不能更改，理由必填（與 API 的驗證一致，畫面不放寬）。
// 項目停在待處理（held）時，只有營運者看得到說明，也不再顯示判定表單，並唯讀顯示暫存的所有權部草稿。
// 所有權部（MIL-223）：兩項都相符時必須填謄本的所有權部，登記名義人由申請人那一列帶入。
// 任一項不符時不填所有權部，改填「謄本上的登記名義人（已遮罩）」。已判定的項目唯讀顯示記下的所有權部。
// 矛盾個案（MIL-225 畫面段二）：項目有個案時，個案區塊取代判定表單（src/components/ownership/conflict/）。
// 送出判定（MIL-225 畫面段 U1）：表單驗證通過後先打預覽 route，在確認的步驟顯示結果，營運者確認後才送出判定。
// 流程的規則（預覽失敗不送出、所有權變更帶 confirm_ownership_change、409 後重新預覽）在 lib/ownership/decision-flow.ts。
// 修正建號項目（item.type 是 anchor_rekey，MIL-219 畫面段）：沒有謄本送件與節點，改顯示 ownership/RekeyReview.tsx 的核准與駁回。
// 其他種類的項目的畫面與行為不變。

interface DecisionFormValues {
  keyMatch: boolean;
  holderMatch: boolean;
  holderMasked: string;
  reason: string;
}

const fetcher: typeof fetch = (input, init) => fetch(input, init);

interface ConfirmState {
  core: DecisionCore;
  reason: string;
  preview: OutcomePreviewView;
  checked: boolean;
  notice: string | null;
  error: string | null;
}

const PREVIEW_ERROR_ID = 'decision-preview-error';

/** 登記名義人欄位的檢查，與 API 同一個函式（不含證號）。 */
function validateHolderMasked(_: unknown, value: string | undefined): Promise<void> {
  const result = validateCheckForm({ keyMatch: true, holderMatch: true, holderMasked: value, reason: '—' });
  return result.ok || result.field !== 'holderMasked' ? Promise.resolve() : Promise.reject(new Error(result.message));
}

/** 修正建號項目的下一步（MIL-219 畫面段）。 */
function rekeyNextStep(detail: OwnershipReviewDetail, rekey: AnchorRekeyReview | null) {
  const { item } = detail;
  const tone = statusPresentation('ownershipItem', ownershipItemStatus(item)).tone;
  if (item.status !== 'open') {
    const step = REKEY_NEXT_STEP[rekeyResolution(item.resolution)];
    return { tone, headline: step.headline, owner: step.owner, detail: step.detail };
  }
  if (!rekey) return { tone, headline: REKEY_NEXT_STEP.review.headline, owner: REKEY_NEXT_STEP.review.owner, detail: '讀不到這個項目的內容。請重新整理頁面。' };
  if (!rekey.has_transcript) return { tone, ...REKEY_NEXT_STEP.awaitingTranscript };
  if (rekey.blocker) return { tone, ...REKEY_NEXT_STEP.rejectOnly, detail: rekey.blocker_message ?? '核准被擋下，只能駁回。' };
  return {
    tone,
    headline: REKEY_NEXT_STEP.review.headline,
    owner: REKEY_NEXT_STEP.review.owner,
    detail: `等待時間：${formatWaiting(item.waitingBusinessMs)}（只算週一到週五）。目標是 1 個工作日內完成核對。`,
  };
}

function nextStepFor(detail: OwnershipReviewDetail, hasSubmission: boolean, rekey: AnchorRekeyReview | null) {
  const { item } = detail;
  if (item.type === 'anchor_rekey') return rekeyNextStep(detail, rekey);
  const status = ownershipItemStatus(item);
  const tone = statusPresentation('ownershipItem', status).tone;
  const waiting = `等待時間：${formatWaiting(item.waitingBusinessMs)}（只算週一到週五）。目標是 1 個工作日內完成核對。`;
  if (!hasSubmission) {
    return { tone, headline: '這個項目沒有謄本送件', owner: '平台營運者', detail: '項目沒有送件資料，無法在這裡核對。' };
  }
  switch (status) {
    case 'pending':
    case 'overdue':
      return { tone, headline: '核對謄本與登錄資料', owner: '平台營運者', detail: waiting };
    case 'held':
      return { tone, headline: '個別聯絡雙方後處理', owner: '平台營運者', detail: HELD_MESSAGE };
    case 'verified':
      return { tone, headline: '已通過核對', owner: '平台營運者', detail: '物件對外狀態是「已核對」，登錄的一方已收到站內通知。' };
    case 'failed':
      return { tone, headline: '核對未通過，等待登錄的一方補件', owner: '登錄的一方', detail: '登錄的一方已收到站內通知，補件後會有新的項目。' };
    case 'superseded':
      return { tone, headline: '項目已被新的項目取代', owner: '平台營運者', detail: '不需要處理。' };
  }
}

function ComparePanels({ detail }: { detail: OwnershipReviewDetail }) {
  const { claimedKey: key, claimedKeyNames: names, submission } = detail;
  const section = [names.sectionName, names.sectionSubName].filter(Boolean).join(' ');
  return (
    <div className={styles.compare}>
      <Card size="small" title="登錄方填的資料">
        <Descriptions
          size="small"
          column={1}
          items={[
            { key: 'org', label: '登錄方組織', children: detail.claimantOrgName ?? '—' },
            { key: 'city', label: '縣市', children: names.cityName ?? key.cityCode },
            { key: 'town', label: '鄉鎮市區', children: names.townName ?? key.townCode },
            { key: 'section', label: '段小段', children: section || key.sectionCode },
            { key: 'building', label: '建號', children: `${key.buildingNo}-${key.subNo}` },
          ]}
        />
      </Card>
      <Card size="small" title="使用者送的謄本資料">
        {submission ? (
          <Flex vertical gap="small">
            <Descriptions
              size="small"
              column={1}
              items={[
                { key: 'owner', label: '主張的所有權人', children: submission.claimed_owner_name },
                { key: 'acquired', label: '謄本取得時間', children: formatTaipeiDate(submission.acquired_at) },
                { key: 'submitted', label: '送出時間', children: formatTaipeiDateTime(submission.submitted_at) },
                { key: 'seq', label: '送件次數', children: `第 ${submission.seq} 次` },
                {
                  key: 'file',
                  label: '謄本原檔',
                  children: detail.fileUrl ? (
                    <a href={detail.fileUrl} target="_blank" rel="noreferrer">
                      開啟 {submission.file_name}（{formatFileSize(submission.byte_size)}）
                    </a>
                  ) : (
                    submission.file_name
                  ),
                },
                ...trustDescriptionItems(submission.trust),
              ]}
            />
            <Typography.Text type="secondary" className="type-caption">
              每次開啟原檔都會留下稽核紀錄。
            </Typography.Text>
          </Flex>
        ) : (
          <EmptyState description="這個項目沒有謄本送件。" />
        )}
      </Card>
    </div>
  );
}

function DecisionForm({ itemId }: { itemId: string }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [form] = Form.useForm<DecisionFormValues>();
  const keyMatch = Form.useWatch('keyMatch', form);
  const holderMatch = Form.useWatch('holderMatch', form);
  const [roster, setRoster] = useState<RosterFormState>(initialRosterForm);
  const [serverError, setServerError] = useState<RosterFormError | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const submitRef = useRef<HTMLButtonElement>(null);
  // 確認視窗關閉動畫結束後要做的事：預設把焦點還給「送出判定」按鈕，有欄位錯誤時移到那個欄位
  const afterCloseFocus = useRef<(() => void) | null>(null);
  const busy = previewing || deciding;

  const decided = keyMatch !== undefined && holderMatch !== undefined;
  const willVerify = keyMatch === true && holderMatch === true;
  // 兩項都相符才填所有權部，任一項不符才填登記名義人
  const { roster: showRoster, holderMasked: showHolderMasked } = decisionFieldVisibility(keyMatch, holderMatch);
  const rosterCheck = useMemo(() => validateRosterForm(roster), [roster]);
  const rosterErrors = useMemo(() => errorsByField(rosterCheck.ok ? [] : rosterCheck.errors), [rosterCheck]);

  const changeRoster = (next: RosterFormState) => {
    setServerError(null);
    setRoster(next);
  };

  // 按下「送出判定」：先檢查全部欄位，有錯就把焦點移到畫面上第一個錯誤欄位，沒有錯才跳出確認
  const attempt = async () => {
    setSubmitted(true);
    let firstAntd: string | undefined;
    try {
      await form.validateFields();
    } catch (error) {
      const first = (error as { errorFields?: Array<{ name: Array<string | number> }> }).errorFields?.[0];
      firstAntd = first ? String(first.name[0]) : undefined;
    }
    const rosterFailed = showRoster && !rosterCheck.ok;
    // 畫面順序：建號與名義人的判定、所有權部、判定理由
    if (firstAntd === 'keyMatch' || firstAntd === 'holderMatch' || firstAntd === 'holderMasked' || (firstAntd && !rosterFailed)) {
      form.scrollToField(firstAntd, { focus: true });
      return;
    }
    if (rosterFailed && !rosterCheck.ok) {
      focusRosterField(rosterCheck.errors[0].field);
      return;
    }
    if (firstAntd) {
      form.scrollToField(firstAntd, { focus: true });
      return;
    }
    await startPreview();
  };
  const userMessages = decided ? mismatchMessages({ keyMatch: keyMatch === true, holderMatch: holderMatch === true }) : [];

  const closeConfirm = (focusAfter?: () => void) => {
    afterCloseFocus.current = focusAfter ?? null;
    setConfirmOpen(false);
  };

  // 預覽與判定共用的錯誤處理。確認視窗開著時，欄位錯誤要先關視窗，焦點才移得到欄位
  const showFailure = (failure: ApiFailure, inModal: boolean) => {
    const leave = (focusAfter: () => void) => {
      if (inModal) closeConfirm(focusAfter);
      else setTimeout(focusAfter, 0);
    };
    switch (failure.kind) {
      case 'roster':
        setServerError(failure.error);
        leave(() => focusRosterField(failure.error.field));
        return;
      case 'field':
        form.setFields([{ name: failure.field, errors: [failure.message] }]);
        leave(() => form.scrollToField(failure.field, { focus: true }));
        return;
      case 'resolved':
        if (inModal) closeConfirm();
        message.error(failure.message);
        router.refresh();
        return;
      default:
        // 沒有權限、找不到項目、網路或伺服器錯誤：錯誤顯示在按下的那個步驟，用 aria-describedby 關聯到按鈕
        if (inModal) setConfirm((c) => (c ? { ...c, error: failure.message } : c));
        else {
          setPreviewError(failure.message);
          // 預覽期間表單停用，按鈕會失去焦點。錯誤出現後把焦點還給按鈕，讀屏軟體會一併讀出錯誤
          setTimeout(() => submitRef.current?.focus(), 0);
        }
    }
  };

  // 打預覽。成功才開確認視窗，失敗時不送出判定
  const startPreview = async () => {
    const values = form.getFieldsValue() as Partial<DecisionFormValues>;
    if (values.keyMatch === undefined || values.holderMatch === undefined) return;
    if (showRoster && !rosterCheck.ok) {
      setSubmitted(true);
      focusRosterField(rosterCheck.errors[0].field);
      return;
    }
    const core = buildDecisionCore({
      keyMatch: values.keyMatch,
      holderMatch: values.holderMatch,
      roster: showRoster && rosterCheck.ok ? rosterCheck.body : null,
      holderMasked: values.holderMasked ?? '',
    });
    setPreviewError(null);
    setPreviewing(true);
    const result = await fetchPreview(fetcher, itemId, core);
    setPreviewing(false);
    if (result.kind === 'failure') {
      showFailure(result.failure, false);
      return;
    }
    setConfirm({ core, reason: values.reason ?? '', preview: result.preview, checked: false, notice: null, error: null });
    setConfirmOpen(true);
  };

  // 在確認的步驟按下確認，才送出判定
  const confirmNow = async () => {
    if (!confirm) return;
    setConfirm({ ...confirm, error: null });
    setDeciding(true);
    const result = await confirmDecision({
      fetcher,
      itemId,
      core: confirm.core,
      reason: confirm.reason,
      preview: confirm.preview,
      ownershipChangeChecked: confirm.checked,
    });
    setDeciding(false);
    switch (result.kind) {
      case 'needs_check':
        return;
      case 'recorded':
        closeConfirm();
        message.open({ type: result.report.level, content: result.report.text, duration: result.report.differs ? 8 : 3 });
        if (result.report.next === 'desk') router.push('/desk');
        else router.refresh();
        return;
      case 'repreview':
        // 預覽之後資料變了：留在確認的步驟，顯示新的結果，核取方塊重新勾
        setConfirm((c) => (c ? { ...c, preview: result.preview, checked: false, notice: OUTCOME_CHANGED_MESSAGE, error: null } : c));
        return;
      case 'failure':
        showFailure(result.failure, true);
    }
  };

  return (
    <Card size="small" title="判定">
      <Form<DecisionFormValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        disabled={busy}
        validateTrigger="onBlur"
        scrollToFirstError={{ focus: true }}
        onFinish={() => void startPreview()}
      >
        <Form.Item label="建號是否與謄本相符" name="keyMatch" validateTrigger="onChange" rules={[{ required: true, message: '請判定建號是否與謄本相符' }]}>
          <Radio.Group
            options={[
              { value: true, label: '建號相符' },
              { value: false, label: '建號不符' },
            ]}
          />
        </Form.Item>
        <Form.Item
          label="登記名義人是否與主張的所有權人相符"
          name="holderMatch"
          validateTrigger="onChange"
          rules={[{ required: true, message: '請判定登記名義人是否與主張的所有權人相符' }]}
        >
          <Radio.Group
            options={[
              { value: true, label: '名義人相符' },
              { value: false, label: '名義人不符' },
            ]}
          />
        </Form.Item>
        {showHolderMasked && (
          <Form.Item
            label="謄本上的登記名義人（已遮罩）"
            name="holderMasked"
            className={shared.fieldNarrow}
            extra="照謄本原樣填遮罩後的姓名。不得填身分證字號。"
            rules={[
              { required: true, whitespace: true, message: '請照謄本填登記名義人（已遮罩）' },
              { max: HOLDER_MASKED_MAX, message: `登記名義人不得超過 ${HOLDER_MASKED_MAX} 字` },
              { validator: validateHolderMasked },
            ]}
          >
            <Input autoComplete="off" />
          </Form.Item>
        )}
        {showRoster && (
          <div className={styles.rosterBlock}>
            <RosterEditor value={roster} onChange={changeRoster} errors={rosterErrors} submitted={submitted} serverError={serverError} disabled={busy} />
          </div>
        )}
        <Form.Item
          label="判定理由"
          name="reason"
          className={shared.fieldMedium}
          extra="理由記在判定紀錄。登錄的一方不會看到這段理由，只會看到固定訊息。"
          rules={[
            { required: true, whitespace: true, message: '請填判定理由' },
            { max: REASON_MAX, message: `判定理由不得超過 ${REASON_MAX} 字` },
          ]}
        >
          <Input.TextArea rows={3} maxLength={REASON_MAX} showCount />
        </Form.Item>
        {decided && (
          <Flex vertical gap="small">
            <Flex align="center" gap="small">
              <Typography.Text>送出後，物件對外狀態是</Typography.Text>
              <StatusTag kind="propertyVerification" value={willVerify ? 'verified' : 'failed'} />
            </Flex>
            {userMessages.length > 0 && (
              <Alert
                type="info"
                showIcon
                title="登錄的一方會看到下列固定訊息"
                description={
                  <ul className={shared.messageList}>
                    {userMessages.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                }
              />
            )}
          </Flex>
        )}
        {previewError && <Alert id={PREVIEW_ERROR_ID} type="error" showIcon title={previewError} />}
        <Form.Item>
          <Button ref={submitRef} type="primary" loading={previewing} onClick={() => void attempt()} aria-describedby={previewError ? PREVIEW_ERROR_ID : undefined}>
            送出判定
          </Button>
        </Form.Item>
      </Form>
      {confirm && (
        <OutcomeConfirmModal
          open={confirmOpen}
          busy={deciding}
          preview={confirm.preview}
          checked={confirm.checked}
          onCheckedChange={(checked) => setConfirm((c) => (c ? { ...c, checked } : c))}
          notice={confirm.notice}
          error={confirm.error}
          onConfirm={() => void confirmNow()}
          onCancel={() => !deciding && closeConfirm()}
          afterClose={() => {
            const focusAfter = afterCloseFocus.current ?? (() => submitRef.current?.focus());
            afterCloseFocus.current = null;
            focusAfter();
          }}
        />
      )}
    </Card>
  );
}

function ResultPanel({ detail }: { detail: OwnershipReviewDetail }) {
  const { node, item } = detail;
  return (
    <Card size="small" title="判定結果">
      <Descriptions
        size="small"
        column={1}
        items={[
          { key: 'result', label: '結果', children: <StatusTag kind="ownershipItem" value={ownershipItemStatus(item)} /> },
          { key: 'key', label: '建號是否與謄本相符', children: <StatusTag kind="documentCheck" value={documentCheckResult(node?.key_match ?? null)} /> },
          { key: 'holder', label: '登記名義人是否相符', children: <StatusTag kind="documentCheck" value={documentCheckResult(node?.holder_match ?? null)} /> },
          { key: 'masked', label: '謄本上的登記名義人（已遮罩）', children: node?.holder_masked ?? '—' },
          { key: 'checked', label: '判定時間', children: formatTaipeiDateTime(node?.checked_at ?? item.resolvedAt) },
        ]}
      />
    </Card>
  );
}

function Inner({ detail, conflict, rekey }: { detail: OwnershipReviewDetail; conflict: OwnershipConflictView | null; rekey: AnchorRekeyReview | null }) {
  const { item, submission } = detail;
  const conflictOpen = conflict?.status === 'open';
  const status = ownershipItemStatus(item);
  const open = item.status === 'open';
  const isRekey = item.type === 'anchor_rekey';
  const step = nextStepFor(detail, submission !== null, rekey);

  return (
    <DetailPage
      header={{
        title: isRekey ? REKEY_DESK_TITLE : '出租權源核對',
        tag: <StatusTag kind="ownershipItem" value={status} />,
        back: { href: '/desk', label: backTo(NAV_LABEL.desk) },
      }}
      notices={
        item.held ? (
          <Alert type="warning" showIcon title="兩項都相符，但這個項目停在待處理" description={`${HELD_MESSAGE}。這段說明只有平台營運者看得到。`} />
        ) : undefined
      }
      nextStep={<NextStep headline={step.headline} owner={step.owner} detail={step.detail} tone={step.tone} />}
      aside={
        <Card size="small" title="項目屬性">
          <Descriptions
            size="small"
            column={1}
            items={[
              { key: 'type', label: '類型', children: queueTypeLabel(item.type) },
              { key: 'id', label: '項目編號末碼', children: shortUlid(item.id) },
              { key: 'org', label: '登錄方組織', children: detail.claimantOrgName ?? '—' },
              { key: 'created', label: '排進審核台', children: formatTaipeiDateTime(item.createdAt) },
              { key: 'waiting', label: open ? '等待時間' : '等待了', children: formatWaiting(item.waitingBusinessMs) },
              ...(item.resolvedAt ? [{ key: 'resolved', label: '結案時間', children: formatTaipeiDateTime(item.resolvedAt) }] : []),
            ]}
          />
        </Card>
      }
    >
      {isRekey ? (
        rekey ? (
          <RekeyReview detail={detail} rekey={rekey} />
        ) : (
          <Card size="small" title="比對資料">
            <EmptyState description="讀不到這個修正建號項目的內容。請重新整理頁面，仍然失敗時請稍後再試。" />
          </Card>
        )
      ) : submission === null ? (
        <Card size="small" title="比對資料">
          <EmptyState description="這個項目沒有謄本送件。" />
        </Card>
      ) : (
        <>
          <ComparePanels detail={detail} />
          {conflict && (
            <ConflictCase
              itemId={item.id}
              conflict={conflict}
              laterSubmission={{
                submittedAt: submission.submitted_at,
                acquiredAt: submission.acquired_at,
                fileName: submission.file_name,
                fileUrl: detail.fileUrl,
              }}
              draft={detail.roster?.status === 'draft' ? detail.roster : null}
            />
          )}
          {!conflict && open && !item.held && <DecisionForm itemId={item.id} />}
          {!open && <ResultPanel detail={detail} />}
          {/* 個案開著時，所有權部的草稿在個案區塊的比對裡顯示，這裡不重複，固定提示才只出現一次 */}
          {detail.roster && !conflictOpen && (item.held || !open) && <RosterReview roster={detail.roster} />}
        </>
      )}
    </DetailPage>
  );
}

// 沿用其他審核台面板的做法：自己包 AntApp，message 才吃得到主題
// conflict 是項目的矛盾個案（MIL-225 畫面段二），由頁面在伺服器端載入。沒有個案時是 null 或不傳。
// rekey 是修正建號項目的內容（MIL-219 畫面段），只有 item.type 是 anchor_rekey 時載入。其他種類是 null 或不傳。
export default function OwnershipReviewPanel({
  detail,
  conflict = null,
  rekey = null,
}: {
  detail: OwnershipReviewDetail;
  conflict?: OwnershipConflictView | null;
  rekey?: AnchorRekeyReview | null;
}) {
  return (
    <AntApp>
      <Inner detail={detail} conflict={conflict} rekey={rekey} />
    </AntApp>
  );
}
