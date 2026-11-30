'use client';

import { useRef, useState } from 'react';
import { Alert, App as AntApp, Button, Card, Checkbox, Descriptions, Flex, Form, Input, Modal, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import {
  REKEY_APPROVE_BUTTON,
  REKEY_APPROVE_HINT,
  REKEY_BLOCKED_PREFIX,
  REKEY_BLOCKED_REFRESH_NOTE,
  REKEY_CARD_TITLES,
  REKEY_CHECK_ERRORS,
  REKEY_CHECK_LABELS,
  REKEY_CONFIRM_ERROR_ID,
  REKEY_CONFIRM_FORM_ID,
  REKEY_CONFIRM_OK,
  REKEY_CONFIRM_TITLES,
  REKEY_DECISION_ERROR_ID,
  REKEY_REASON_ID,
  REKEY_REASON_LABEL,
  REKEY_REASON_DEFAULT_NOTICE,
  REKEY_REASON_LOCKED_NOTICE,
  REKEY_REASON_MAX,
  REKEY_REASON_NOTICE,
  REKEY_REJECT_BUTTON,
  REKEY_REJECT_DEFAULT_REASON,
  REKEY_RESOLUTION_TEXT,
  REKEY_TRANSCRIPT_LABELS,
  borrowedNames,
  rekeyConfirmLines,
  rekeyDeskKeyText,
  rekeyDeskMode,
  rekeyKeyRows,
  rekeyReasonLocked,
  rekeyResolution,
  validateRekeyReasonText,
  type RekeyDecisionDraft,
  type RekeyKeyNames,
} from '@/lib/ownership/rekey-display';
import { sendRekeyDecision, type RekeyDecisionFailure } from '@/lib/ownership/rekey-flow';
import type { OwnershipReviewDetail } from '@/lib/ownership/desk';
import type { AnchorRekeyReview } from '@/lib/types';
import shared from './shared.module.css';
import styles from './RekeyReview.module.css';

// 審核台的修正建號項目（MIL-219 畫面段，ADR-0031）：已成立物件的申請人修正建號，營運者核准或駁回。
// 並排顯示現在的建號與申請的新建號，再顯示新謄本與已核對的遮罩登記名義人。
// 核准：營運者看過新謄本，勾兩項比對（新謄本的建號就是申請的新建號、登記名義人相同），兩項都勾才能送出。
// 核准被擋下時（rekey.blocker 有值）核准鈕停用並顯示說明，只能駁回。
// 駁回：原因原文顯示給申請人。畫面固定提醒不得寫別人的資料、不得說明新建號為什麼不能用。
//   新建號已有人持有或有開啟中的衝突個案時，資料庫會改用預設原因，畫面把原因框鎖成預設文字並說明。
// 兩種決定都先開確認視窗，視窗裡的按鈕是原生的送出按鈕（F14）。決定送出後不能更改。
// 流程與錯誤分類在 lib/ownership/rekey-flow.ts，文字與判斷在 lib/ownership/rekey-display.ts。

const fetcher: typeof fetch = (input, init) => fetch(input, init);

type Detail = Pick<OwnershipReviewDetail, 'item' | 'claimantOrgName' | 'claimedKey' | 'claimedKeyNames' | 'fileUrl'>;

function rows(items: ReturnType<typeof rekeyKeyRows>) {
  return items.map((r) => ({ key: r.key, label: r.label, children: r.value }));
}

/** 現在的建號、申請的新建號、新謄本與已核對的資料。 */
export function RekeyComparePanels({ detail, rekey }: { detail: Detail; rekey: AnchorRekeyReview }) {
  const names: RekeyKeyNames = detail.claimedKeyNames;
  const claimed = rekey.claimed_key;
  const current = rekey.current_key;
  return (
    <div className={styles.compare}>
      <Card size="small" title={REKEY_CARD_TITLES.current}>
        <Descriptions size="small" column={1} items={rows(rekeyKeyRows(current, borrowedNames(current, claimed, names)))} />
      </Card>
      <Card size="small" title={REKEY_CARD_TITLES.claimed}>
        <Descriptions size="small" column={1} items={rows(rekeyKeyRows(claimed, names))} />
      </Card>
      <Card size="small" title={REKEY_CARD_TITLES.transcript} className={styles.full}>
        <Flex vertical gap="small">
          <Descriptions
            size="small"
            column={1}
            items={[
              { key: 'org', label: REKEY_TRANSCRIPT_LABELS.org, children: detail.claimantOrgName ?? '—' },
              { key: 'holder', label: REKEY_TRANSCRIPT_LABELS.holder, children: rekey.holder_masked ?? '—' },
              {
                key: 'file',
                label: REKEY_TRANSCRIPT_LABELS.file,
                children:
                  rekey.has_transcript && detail.fileUrl ? (
                    <a href={detail.fileUrl} target="_blank" rel="noreferrer">
                      開啟 {rekey.transcript_file_name ?? '新謄本'}
                    </a>
                  ) : (
                    REKEY_TRANSCRIPT_LABELS.missing
                  ),
              },
            ]}
          />
          {rekey.has_transcript && (
            <Typography.Text type="secondary" className="type-caption">
              {REKEY_TRANSCRIPT_LABELS.auditNote}
            </Typography.Text>
          )}
        </Flex>
      </Card>
    </div>
  );
}

/** 已結案的結果。駁回時顯示申請人讀到的原因原文。 */
export function RekeyResultPanel({ detail, rekey }: { detail: Detail; rekey: AnchorRekeyReview }) {
  const { item } = detail;
  const resolution = rekeyResolution(item.resolution);
  return (
    <Card size="small" title={REKEY_CARD_TITLES.result}>
      <Descriptions
        size="small"
        column={1}
        items={[
          { key: 'result', label: '結果', children: REKEY_RESOLUTION_TEXT[resolution] },
          ...(resolution === 'rejected' ? [{ key: 'reason', label: '申請人讀到的原因', children: rekey.reject_reason ?? '—' }] : []),
          { key: 'resolved', label: '結案時間', children: formatTaipeiDateTime(item.resolvedAt) },
        ]}
      />
    </Card>
  );
}

interface ConfirmBodyProps {
  draft: RekeyDecisionDraft;
  keys: { current: string; claimed: string };
  error?: string | null;
}

/** 確認視窗的內容。彈出視窗在伺服器端不輸出，內容與按鈕列分開，才能用靜態輸出測文字。 */
export function RekeyConfirmBody({ draft, keys, error = null }: ConfirmBodyProps) {
  return (
    <div className={styles.confirm}>
      <ul className={styles.confirmLines}>
        {rekeyConfirmLines(draft, keys).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {draft.verdict === 'reject' && (
        <>
          <p className={styles.reasonLabel}>申請人會讀到的原因</p>
          <blockquote className={styles.reasonQuote}>{draft.reason}</blockquote>
        </>
      )}
      {error && (
        <Typography.Paragraph type="danger" id={REKEY_CONFIRM_ERROR_ID} role="alert" className={styles.error}>
          {error}
        </Typography.Paragraph>
      )}
    </div>
  );
}

/** 確認視窗的按鈕列。確認鈕是原生的送出按鈕，用 form 屬性對到內容裡的表單（F14）。 */
export function RekeyConfirmFooter({ verdict, busy, error = null, onCancel }: { verdict: 'approve' | 'reject'; busy: boolean; error?: string | null; onCancel: () => void }) {
  return (
    <>
      <Button onClick={onCancel} disabled={busy}>
        取消
      </Button>
      <Button type="primary" htmlType="submit" form={REKEY_CONFIRM_FORM_ID} loading={busy} aria-describedby={error ? REKEY_CONFIRM_ERROR_ID : undefined}>
        {REKEY_CONFIRM_OK[verdict]}
      </Button>
    </>
  );
}

interface ApproveValues {
  keyMatch?: boolean;
  holderMatch?: boolean;
}

interface RejectValues {
  reason?: string;
}

const mustBeChecked = (message: string) => (_: unknown, value: boolean | undefined) => (value === true ? Promise.resolve() : Promise.reject(new Error(message)));

/** 原因欄位的檢查。原因框鎖成預設文字時不檢查。 */
const reasonRule = (locked: boolean) => (_: unknown, value: string | undefined) => {
  const problem = locked ? null : validateRekeyReasonText(value);
  return problem ? Promise.reject(new Error(problem)) : Promise.resolve();
};

/** 核准與駁回的兩張卡片，加上確認視窗。項目必須是開著的。 */
export function RekeyDecision({ itemId, rekey }: { itemId: string; rekey: AnchorRekeyReview }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [approveForm] = Form.useForm<ApproveValues>();
  const [rejectForm] = Form.useForm<RejectValues>();
  const [draft, setDraft] = useState<RekeyDecisionDraft | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const approveRef = useRef<HTMLButtonElement>(null);
  const rejectRef = useRef<HTMLButtonElement>(null);
  // 視窗關閉動畫結束後要做的事：預設把焦點還給按下的按鈕，欄位有錯時移到那個欄位
  const afterCloseFocus = useRef<(() => void) | null>(null);
  const lastTrigger = useRef<'approve' | 'reject'>('approve');

  const mode = rekeyDeskMode({ status: 'open' }, rekey);
  const approveBlocked = mode === 'reject_only';
  const locked = rekeyReasonLocked(rekey.blocker);
  const keys = { current: rekeyDeskKeyText(rekey.current_key), claimed: rekeyDeskKeyText(rekey.claimed_key) };

  const closeModal = (focusAfter?: () => void) => {
    afterCloseFocus.current = focusAfter ?? null;
    setOpen(false);
  };

  const openModal = (next: RekeyDecisionDraft) => {
    lastTrigger.current = next.verdict;
    setNotice(null);
    setModalError(null);
    setDraft(next);
    setOpen(true);
  };

  const submitApprove = () => openModal({ verdict: 'approve' });

  const submitReject = (values: RejectValues) => {
    const reason = locked ? REKEY_REJECT_DEFAULT_REASON : (values.reason ?? '').trim();
    openModal({ verdict: 'reject', reason, reasonLocked: locked });
  };

  const showFailure = (failure: RekeyDecisionFailure) => {
    switch (failure.kind) {
      case 'blocked':
        // 核准被擋下：關視窗，顯示原因，重新讀取後核准鈕會停用
        closeModal(() => rejectRef.current?.focus());
        setNotice(`${failure.message}。${REKEY_BLOCKED_REFRESH_NOTE}`);
        router.refresh();
        return;
      case 'checks_failed': {
        const name = failure.field === 'holder_match' ? 'holderMatch' : 'keyMatch';
        approveForm.setFields([{ name, errors: [failure.message] }]);
        closeModal(() => approveForm.scrollToField(name, { focus: true }));
        return;
      }
      case 'already_resolved':
        closeModal();
        message.error(failure.message);
        router.refresh();
        return;
      case 'field':
        if (failure.field === 'reason') {
          rejectForm.setFields([{ name: 'reason', errors: [failure.message] }]);
          closeModal(() => rejectForm.scrollToField('reason', { focus: true }));
          return;
        }
        setModalError(failure.message);
        return;
      default:
        // 沒有權限、找不到項目、網路或伺服器錯誤：錯誤留在確認視窗，用 aria-describedby 關聯到確認鈕
        setModalError(failure.message);
    }
  };

  const confirmNow = async () => {
    if (!draft) return;
    setModalError(null);
    setBusy(true);
    const result = await sendRekeyDecision(
      fetcher,
      itemId,
      draft.verdict === 'approve' ? { verdict: 'approve', key_match: true, holder_match: true } : { verdict: 'reject', reason: draft.reason },
    );
    setBusy(false);
    if (result.kind === 'failure') {
      showFailure(result.failure);
      return;
    }
    closeModal();
    message.open({ type: result.outcome === 'unchanged' ? 'info' : 'success', content: result.message });
    router.refresh();
  };

  return (
    <Flex vertical gap="middle">
      {notice && <Alert id={REKEY_DECISION_ERROR_ID} type="error" showIcon title={notice} />}
      <Card size="small" title={REKEY_CARD_TITLES.approve}>
        {approveBlocked ? (
          <Flex vertical gap="small">
            <Alert type="warning" showIcon title={REKEY_BLOCKED_PREFIX} description={rekey.blocker_message ?? undefined} id="rekey-blocker" />
            <div>
              <Button type="primary" disabled aria-describedby="rekey-blocker">
                {REKEY_APPROVE_BUTTON}
              </Button>
            </div>
          </Flex>
        ) : (
          <Form<ApproveValues>
            form={approveForm}
            layout="vertical"
            requiredMark={false}
            disabled={busy}
            validateTrigger="onChange"
            scrollToFirstError={{ focus: true }}
            onFinish={submitApprove}
          >
            <Typography.Paragraph type="secondary" className={styles.hint}>
              {REKEY_APPROVE_HINT}
            </Typography.Paragraph>
            <div className={styles.checks}>
              <Form.Item name="keyMatch" valuePropName="checked" rules={[{ validator: mustBeChecked(REKEY_CHECK_ERRORS.key) }]}>
                <Checkbox>{REKEY_CHECK_LABELS.key}</Checkbox>
              </Form.Item>
              <Form.Item name="holderMatch" valuePropName="checked" rules={[{ validator: mustBeChecked(REKEY_CHECK_ERRORS.holder) }]}>
                <Checkbox>{REKEY_CHECK_LABELS.holder}</Checkbox>
              </Form.Item>
            </div>
            <Form.Item>
              <Button ref={approveRef} type="primary" htmlType="submit">
                {REKEY_APPROVE_BUTTON}
              </Button>
            </Form.Item>
          </Form>
        )}
      </Card>
      <Card size="small" title={REKEY_CARD_TITLES.reject}>
        <Form<RejectValues>
          // 原因框鎖定與否改變時重新建立，欄位值回到預設文字
          key={locked ? 'locked' : 'open'}
          form={rejectForm}
          layout="vertical"
          requiredMark={false}
          disabled={busy}
          validateTrigger="onBlur"
          scrollToFirstError={{ focus: true }}
          initialValues={{ reason: REKEY_REJECT_DEFAULT_REASON }}
          onFinish={submitReject}
        >
          <Form.Item
            label={REKEY_REASON_LABEL}
            name="reason"
            className={shared.fieldMedium}
            extra={
              <Flex vertical gap="small">
                <span>{REKEY_REASON_NOTICE}</span>
                <span>{REKEY_REASON_DEFAULT_NOTICE}</span>
                {locked && <span>{REKEY_REASON_LOCKED_NOTICE}</span>}
              </Flex>
            }
            rules={[{ validator: reasonRule(locked) }]}
          >
            <Input id={REKEY_REASON_ID} autoComplete="off" maxLength={REKEY_REASON_MAX} showCount readOnly={locked} />
          </Form.Item>
          <Form.Item>
            <Button ref={rejectRef} htmlType="submit">
              {REKEY_REJECT_BUTTON}
            </Button>
          </Form.Item>
        </Form>
      </Card>
      {draft && (
        <Modal
          title={REKEY_CONFIRM_TITLES[draft.verdict]}
          open={open}
          onCancel={() => !busy && closeModal()}
          afterClose={() => {
            const focusAfter = afterCloseFocus.current ?? (() => (lastTrigger.current === 'approve' ? approveRef : rejectRef).current?.focus());
            afterCloseFocus.current = null;
            focusAfter();
          }}
          mask={{ closable: false }}
          focusable={{ trap: true, focusTriggerAfterClose: false }}
          destroyOnHidden
          footer={<RekeyConfirmFooter verdict={draft.verdict} busy={busy} error={modalError} onCancel={() => closeModal()} />}
        >
          <form
            id={REKEY_CONFIRM_FORM_ID}
            onSubmit={(event) => {
              event.preventDefault();
              void confirmNow();
            }}
          >
            <RekeyConfirmBody draft={draft} keys={keys} error={modalError} />
          </form>
        </Modal>
      )}
    </Flex>
  );
}

/** 修正建號項目的主體：比對資料，加上決定的卡片或結果。 */
export default function RekeyReview({ detail, rekey }: { detail: Detail; rekey: AnchorRekeyReview }) {
  const mode = rekeyDeskMode(detail.item, rekey);
  return (
    <>
      <RekeyComparePanels detail={detail} rekey={rekey} />
      {mode === 'resolved' ? <RekeyResultPanel detail={detail} rekey={rekey} /> : <RekeyDecision itemId={detail.item.id} rekey={rekey} />}
    </>
  );
}
