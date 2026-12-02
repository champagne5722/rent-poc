'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Descriptions, Flex, Form, Radio, Table, Typography, Upload } from 'antd';
import type { UploadFile } from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import ConfirmButton from '@/components/inspection/ConfirmButton';
import CardNote from '@/components/page/CardNote';
import SettingsSection from '@/components/page/SettingsSection';
import StatusTag from '@/components/StatusTag';
import {
  CONSENT_FILE_ACCEPT,
  COVERED_FIELD_EXTRA,
  COVERED_FIELD_LABEL,
  EMPTY_LIST_TEXT,
  FILE_FIELD_LABEL,
  KIND_FIELD_LABEL,
  KIND_OPTIONS,
  NOTICE_AGREE_LABEL,
  NOTICE_AGREED_TEXT,
  NOTICE_INTRO,
  NOTICE_OBJECTED_TEXT,
  NOTICE_OBJECT_LABEL,
  NO_COVER_OPTIONS_TEXT,
  PANEL_ANCHOR_ID,
  PANEL_NOTE,
  PANEL_LOAD_FAILED_TEXT,
  PANEL_TITLE,
  PENDING_BLOCK_TEXT,
  RELOAD_LABEL,
  REQUEST_PANEL_INTRO,
  ROSTER_LOADING_TEXT,
  ROSTER_LOAD_FAILED_TEXT,
  UPLOADED_TEXT,
  UPLOAD_LABEL,
  WITHDRAWN_TEXT,
  WITHDRAW_BODY,
  WITHDRAW_LABEL,
  WITHDRAW_TITLE,
  consentRowView,
  coverOptions,
  coveredRowsPayload,
  fileProblemText,
  fileRuleText,
  kindHint,
  noticeFailureText,
  notCountedNote,
  panelVisible,
  panelVisibleFor,
  parseConsentList,
  parseRoster,
  ruleLines,
  summaryHeadline,
  summaryItems,
  templateDownload,
  uploadFailure,
  withdrawFailureText,
  type ConsentRowView,
  type UploadField,
} from '@/lib/co-owner-consent/panel-text';
import { NOTICE_STALE_TEXT, hasNoticeVersion, isNoticeStale } from '@/lib/labels/consent-notice-labels';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import type { CoOwnerConsentKind, CoOwnerConsentList, PropertyOwnershipRoster, RequestCoOwnerConsentList } from '@/lib/types';
import styles from './CoOwnerConsentPanel.module.css';

// 屋主端的共有人同意書面板（MIL-227 畫面段乙），掛在合約詳情的草稿區（租賃合約）。
// 面板自己讀 GET /api/contracts/[id]/co-owner-consents，不改 contract-detail-load.ts。
// 隱藏的條件：summary 不是 evaluated、共有人只有一位、身分只能查看或合約不是自己的（403、404）。業者因申請持有物件時 summary 也不是 evaluated。
// 達標之後面板仍然顯示：屋主要看到人數、合計與撤回同意後的失效狀態。只顯示人數與合計，沒有姓名與列號。
// 先顯示告知全文與同意按鈕，同意之後才顯示上傳表單。告知照伺服端的原文，含【待法務確認】，不改字。
// 已上傳的清單只顯示「涵蓋 N 位」，不把涵蓋的列對回姓名。屋主不開自己上傳的原檔。
// `initial` 給伺服器端渲染與測試：沒有它時，掛載後自己讀 GET。
// 畫面段丙：目標有兩種。合約（屋主自己的租賃合約）讀 /api/contracts/[id]/co-owner-consents。
// 申請加租賃單位（業者主辦的合約，屋主補同意書）讀 /api/mandate-requests/[id]/units/[unitId]/co-owner-consents。
// 申請不是「已接受而且合約還沒送出」時（open 為 false），只顯示已有的同意書，沒有告知、上傳與撤下。沒有同意書時隱藏。

/** 申請目標：這份申請的哪一個租賃單位。open 是申請目前還能不能上傳。 */
export interface RequestConsentTarget {
  requestId: string;
  unitId: string;
  open: boolean;
  /** 同一份申請有多個租賃單位時，用來分辨面板的文字（地址與單位種類）。 */
  unitLabel?: string;
}

interface PanelCommonProps {
  /** 租賃單位所在的物件。選涵蓋的共有人時，用它讀遮罩名單。 */
  propertyId: string;
  initial?: { list: CoOwnerConsentList | RequestCoOwnerConsentList; roster?: PropertyOwnershipRoster | null };
  /** 面板內送出按鈕的樣式。預設 primary。同一個畫面已有主要動作時傳 default（合約詳情頁，#259）。 */
  submitType?: 'primary' | 'default';
}

export type CoOwnerConsentPanelProps = PanelCommonProps &
  ({ contractId: string; request?: undefined } | { contractId?: undefined; request: RequestConsentTarget });

interface UploadFormValues {
  kind?: CoOwnerConsentKind;
  file?: UploadFile[];
  covered?: number[];
}

type PanelStatus = 'loading' | 'ready' | 'hidden' | 'failed';
type NoticeAnswer = 'none' | 'agree' | 'object';

const codeOf = (json: unknown): unknown => (typeof json === 'object' && json !== null ? (json as { code?: unknown }).code : undefined);

/** 種類欄的說明：固定文字，共有人同意書另有下載範本的連結（MIL-269）。連結是檔案下載，所以用 download。 */
function KindHint({ kind }: { kind: CoOwnerConsentKind }) {
  const download = templateDownload(kind);
  return (
    <>
      {kindHint(kind)}
      {download && (
        <>
          {' '}
          <Typography.Link href={download.href} download>
            {download.label}
          </Typography.Link>
        </>
      )}
    </>
  );
}

export default function CoOwnerConsentPanel({ contractId, request, propertyId, initial, submitType = 'primary' }: CoOwnerConsentPanelProps) {
  const base = request
    ? `/api/mandate-requests/${encodeURIComponent(request.requestId)}/units/${encodeURIComponent(request.unitId)}/co-owner-consents`
    : `/api/contracts/${encodeURIComponent(contractId)}/co-owner-consents`;
  const target = request ? 'request' : 'contract';
  const readOnly = request !== undefined && !request.open;
  const anchorId = request ? `${PANEL_ANCHOR_ID}-${request.unitId}` : PANEL_ANCHOR_ID;
  const [list, setList] = useState<CoOwnerConsentList | RequestCoOwnerConsentList | null>(initial?.list ?? null);
  const [status, setStatus] = useState<PanelStatus>(initial ? (panelVisibleFor(initial.list, readOnly) ? 'ready' : 'hidden') : 'loading');
  const [roster, setRoster] = useState<PropertyOwnershipRoster | null>(initial?.roster ?? null);
  const [rosterFailed, setRosterFailed] = useState(false);
  const [answer, setAnswer] = useState<NoticeAnswer>('none');
  const [noticeBusy, setNoticeBusy] = useState<NoticeAnswer | null>(null);
  const [noticeError, setNoticeError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  // 撤下失敗的原因，顯示在確認視窗內。已不在待核對（409）時那一列會消失，改用 listError 顯示在頁面上
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [form] = Form.useForm<UploadFormValues>();
  const kind = Form.useWatch('kind', form) ?? 'consent_letter';

  const apply = useCallback(
    (next: CoOwnerConsentList | RequestCoOwnerConsentList) => {
      setList(next);
      setStatus(panelVisibleFor(next, readOnly) ? 'ready' : 'hidden');
    },
    [readOnly],
  );

  const load = useCallback(async () => {
    try {
      const res = await fetch(base);
      // 身分只能查看（403）與不是自己的合約（404）：面板隱藏，不顯示錯誤
      if (res.status === 403 || res.status === 404) {
        setStatus('hidden');
        return;
      }
      const parsed = res.ok ? parseConsentList(await res.json().catch(() => null)) : null;
      if (!parsed) {
        setStatus('failed');
        return;
      }
      apply(parsed);
    } catch (error) {
      console.error('讀取共有人同意書失敗', error);
      setStatus('failed');
    }
  }, [base, apply]);

  const skipFirst = useRef(initial !== undefined);
  useEffect(() => {
    if (skipFirst.current) {
      skipFirst.current = false;
      return;
    }
    void load();
  }, [load]);

  // 同意告知之後才需要名單。名單換新（name_mismatch）時 roster 設回 null，這裡重讀。
  // 失敗時 rosterFailed 為 true，按「重新讀取」把它設回 false，這裡就會再讀一次
  const needRoster = status === 'ready' && list?.notice.agreed === true && roster === null && !rosterFailed;
  useEffect(() => {
    if (!needRoster) return;
    let cancelled = false;
    fetch(`/api/properties/${encodeURIComponent(propertyId)}/ownership-roster`)
      .then((res) => (res.ok ? res.json().catch(() => null) : null))
      .then((json: unknown) => {
        if (cancelled) return;
        const parsed = parseRoster(json);
        if (parsed) setRoster(parsed);
        else setRosterFailed(true);
      })
      .catch((error: unknown) => {
        console.error('讀取所有權部失敗', error);
        if (!cancelled) setRosterFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [needRoster, propertyId]);

  if (status === 'loading' || status === 'hidden' || (status === 'ready' && list === null)) return null;

  if (status === 'failed' || list === null) {
    return (
      <div id={anchorId} className={styles.anchor}>
        <SettingsSection title={PANEL_TITLE}>
          <Alert type="warning" showIcon title={PANEL_LOAD_FAILED_TEXT} role="alert" />
          <div>
            <Button onClick={() => void load()}>{RELOAD_LABEL}</Button>
          </div>
        </SettingsSection>
      </div>
    );
  }

  const decideNotice = async (decision: 'agree' | 'object') => {
    // 送出的版本是畫面顯示的那份告知的版本（MIL-262）。沒有版本時不送
    const version = list.notice.version;
    if (!hasNoticeVersion(version)) return;
    setNoticeBusy(decision);
    setNoticeError(null);
    try {
      const res = await fetch(`${base}/notice`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, version }) });
      const json: unknown = await res.json().catch(() => null);
      if (isNoticeStale(res.status, json)) {
        // 告知已更新：重新讀清單換成新的告知，清掉答案，再顯示固定文字。不自動重送
        setAnswer('none');
        await load();
        setNoticeError(NOTICE_STALE_TEXT);
        return;
      }
      const parsed = res.ok ? parseConsentList(json) : null;
      if (!parsed) {
        setNoticeError(noticeFailureText(res.status));
        return;
      }
      setAnswer(decision);
      apply(parsed);
    } catch (error) {
      console.error('告知表態失敗', error);
      setNoticeError(noticeFailureText(0));
    } finally {
      setNoticeBusy(null);
    }
  };

  const showFailure = (text: string, field: UploadField | null) => {
    if (field && field !== 'kind') {
      form.setFields([{ name: field, errors: [text] }]);
      setFormError(null);
      setTimeout(() => form.scrollToField(field, { focus: true }), 0);
      return;
    }
    setFormError(text);
  };

  const upload = async (values: UploadFormValues) => {
    const file = values.file?.[0]?.originFileObj;
    if (!file || !roster) return;
    const body = new FormData();
    body.set('file', file);
    body.set('kind', values.kind ?? 'consent_letter');
    body.set('covered_rows', coveredRowsPayload(values.covered ?? [], roster));
    setBusy(true);
    setFormError(null);
    setListError(null);
    setDone(null);
    try {
      const res = await fetch(base, { method: 'POST', body });
      const json: unknown = await res.json().catch(() => null);
      if (res.ok) {
        form.resetFields();
        setDone(UPLOADED_TEXT);
        await load();
        return;
      }
      const failed = uploadFailure(res.status, codeOf(json), list.max_bytes, target);
      // 所有權部換新：只清掉已選的列，檔案與種類留著
      if (failed.rereadRoster) {
        form.setFieldValue('covered', []);
        setRoster(null);
      }
      showFailure(failed.text, failed.field);
      if (failed.reloadList) await load();
    } catch (error) {
      console.error('上傳共有人同意書失敗', error);
      setFormError(uploadFailure(0, undefined, list.max_bytes, target).text);
    } finally {
      setBusy(false);
    }
  };

  // 回 false 代表失敗，確認視窗維持開啟並顯示 withdrawError
  const withdraw = async (consentId: string): Promise<boolean> => {
    setWithdrawing(true);
    setListError(null);
    setWithdrawError(null);
    setDone(null);
    try {
      const res = await fetch(`${base}/${encodeURIComponent(consentId)}/withdraw`, { method: 'POST' });
      if (res.ok) {
        setDone(WITHDRAWN_TEXT);
        await load();
        return true;
      }
      const json: unknown = await res.json().catch(() => null);
      const text = withdrawFailureText(res.status, codeOf(json));
      if (res.status === 409) {
        setListError(text);
        await load();
        return true;
      }
      setWithdrawError(text);
      return false;
    } catch (error) {
      console.error('撤下共有人同意書失敗', error);
      setWithdrawError(withdrawFailureText(0, undefined));
      return false;
    } finally {
      setWithdrawing(false);
    }
  };

  const items = summaryItems(list.summary);
  const options = roster ? coverOptions(roster) : [];
  const countedNote = notCountedNote(list.summary, list.consents);
  const rows = list.consents.map(consentRowView);
  const met = list.summary.met === true;
  // 唯讀時，summary 不是已評估（或只有一位共有人）就不顯示人數與門檻，只列已有的同意書
  const showSummary = panelVisible(list.summary);

  const columns = [
    { title: '種類', key: 'kind', render: (_: unknown, r: ConsentRowView) => `${r.kindLabel}（第 ${r.seq} 份）` },
    { title: '上傳時間', key: 'at', render: (_: unknown, r: ConsentRowView) => formatTaipeiDateTime(r.uploadedAt) },
    {
      title: '狀態',
      key: 'status',
      render: (_: unknown, r: ConsentRowView) => (
        <div className={styles.cell}>
          <span>
            <StatusTag kind="coOwnerConsent" value={r.status} />
          </span>
          {r.detail && <Typography.Text type="secondary">{r.detail}</Typography.Text>}
        </div>
      ),
    },
    { title: '涵蓋', key: 'covered', render: (_: unknown, r: ConsentRowView) => r.coveredText },
    {
      title: '操作',
      key: 'actions',
      render: (_: unknown, r: ConsentRowView) =>
        r.canWithdraw && !readOnly ? (
          <ConfirmButton
            label={WITHDRAW_LABEL}
            title={WITHDRAW_TITLE}
            body={WITHDRAW_BODY}
            okText={WITHDRAW_LABEL}
            cancelText="取消"
            loading={withdrawing}
            error={withdrawError}
            danger
            onConfirm={() => withdraw(r.id)}
          />
        ) : null,
    },
  ];

  return (
    <div id={anchorId} className={styles.anchor}>
      <SettingsSection title={PANEL_TITLE}>
        <Flex vertical gap="middle">
          {request?.unitLabel && <Typography.Text strong>{request.unitLabel}</Typography.Text>}
          {request && !readOnly && <Typography.Text>{REQUEST_PANEL_INTRO}</Typography.Text>}
          {showSummary && (
            <>
              <Alert type={met ? 'success' : 'info'} showIcon title={summaryHeadline(met)} role="status" />
              {items && <Descriptions size="small" column={{ xs: 1, sm: 2, lg: 3 }} items={items.map((i) => ({ key: i.key, label: i.label, children: i.value }))} />}
              <ul className={styles.rules}>
                {ruleLines().map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {countedNote && <Alert type="warning" showIcon title={countedNote} role="status" />}
            </>
          )}
        </Flex>

        {readOnly ? null : !list.notice.agreed ? (
          <Flex vertical gap="small">
            <Typography.Text strong>{list.notice.title}</Typography.Text>
            <Typography.Text type="secondary">{NOTICE_INTRO}</Typography.Text>
            <Typography.Paragraph className={styles.noticeText}>{list.notice.text}</Typography.Paragraph>
            {answer === 'object' && <Alert type="warning" showIcon title={NOTICE_OBJECTED_TEXT} role="status" />}
            {noticeError && <Alert type="error" showIcon title={noticeError} role="alert" />}
            <Flex gap="small" wrap>
              <Button type={submitType} loading={noticeBusy === 'agree'} disabled={noticeBusy !== null || !hasNoticeVersion(list.notice.version)} onClick={() => void decideNotice('agree')}>
                {NOTICE_AGREE_LABEL}
              </Button>
              <Button loading={noticeBusy === 'object'} disabled={noticeBusy !== null || !hasNoticeVersion(list.notice.version)} onClick={() => void decideNotice('object')}>
                {NOTICE_OBJECT_LABEL}
              </Button>
            </Flex>
          </Flex>
        ) : (
          <Flex vertical gap="small">
            {answer === 'agree' && <Alert type="success" showIcon title={NOTICE_AGREED_TEXT} role="status" />}
            <CardNote>{PANEL_NOTE}</CardNote>
            <Typography.Text strong>{UPLOAD_LABEL}</Typography.Text>
            <Typography.Paragraph className={styles.line}>{list.requirements}</Typography.Paragraph>
            {list.has_pending && <Alert type="info" showIcon title={PENDING_BLOCK_TEXT} role="status" />}
            {formError && <Alert type="error" showIcon title={formError} role="alert" />}
            {roster === null && !rosterFailed && <Typography.Text type="secondary">{ROSTER_LOADING_TEXT}</Typography.Text>}
            {rosterFailed && (
              <Flex vertical gap="small" align="flex-start">
                <Alert type="warning" showIcon title={ROSTER_LOAD_FAILED_TEXT} role="alert" />
                <Button onClick={() => setRosterFailed(false)}>{RELOAD_LABEL}</Button>
              </Flex>
            )}
            {roster !== null && (
              <Form<UploadFormValues>
                form={form}
                name={request ? `co-owner-consent-upload-${request.unitId}` : 'co-owner-consent-upload'}
                layout="vertical"
                requiredMark={false}
                validateTrigger="onBlur"
                disabled={list.has_pending || busy}
                scrollToFirstError={{ focus: true }}
                initialValues={{ kind: 'consent_letter', file: [], covered: [] }}
                onFinish={(values) => void upload(values)}
              >
                <Form.Item label={KIND_FIELD_LABEL} name="kind" validateTrigger="onChange" extra={<KindHint kind={kind} />}>
                  <Radio.Group options={KIND_OPTIONS} />
                </Form.Item>
                <Form.Item
                  label={FILE_FIELD_LABEL}
                  name="file"
                  valuePropName="fileList"
                  getValueFromEvent={(event: { fileList?: UploadFile[] }) => event?.fileList ?? []}
                  validateTrigger="onChange"
                  rules={[{ validator: (_, files: UploadFile[] | undefined) => {
                    const problem = fileProblemText(files?.[0], list.max_bytes);
                    return problem ? Promise.reject(new Error(problem)) : Promise.resolve();
                  } }]}
                  extra={fileRuleText(list.max_bytes)}
                >
                  <Upload accept={CONSENT_FILE_ACCEPT} maxCount={1} beforeUpload={() => false}>
                    <Button icon={<UploadOutlined />}>選擇檔案</Button>
                  </Upload>
                </Form.Item>
                <Form.Item
                  label={COVERED_FIELD_LABEL}
                  name="covered"
                  validateTrigger="onChange"
                  rules={[{ validator: (_, value: number[] | undefined) => ((value ?? []).length > 0 ? Promise.resolve() : Promise.reject(new Error('請選這份文件涵蓋的共有人。'))) }]}
                  extra={options.length > 0 ? COVERED_FIELD_EXTRA : NO_COVER_OPTIONS_TEXT}
                >
                  <Checkbox.Group>
                    <div className={styles.coverGroup}>
                      {options.map((option) => (
                        <Checkbox key={option.value} value={option.value}>
                          {option.label}
                        </Checkbox>
                      ))}
                    </div>
                  </Checkbox.Group>
                </Form.Item>
                <Form.Item>
                  <Button type={submitType} htmlType="submit" loading={busy}>
                    {UPLOAD_LABEL}
                  </Button>
                </Form.Item>
              </Form>
            )}
          </Flex>
        )}

        <Flex vertical gap="small">
          {done && <Alert type="success" showIcon title={done} role="status" />}
          {listError && <Alert type="error" showIcon title={listError} role="alert" />}
          {rows.length === 0 ? (
            <Typography.Text type="secondary">{EMPTY_LIST_TEXT}</Typography.Text>
          ) : (
            <Table<ConsentRowView> size="small" rowKey="id" pagination={false} dataSource={rows} columns={columns} scroll={{ x: 'max-content' }} aria-label="已上傳的同意書" />
          )}
        </Flex>
        {(readOnly || !list.notice.agreed) && <CardNote>{PANEL_NOTE}</CardNote>}
      </SettingsSection>
    </div>
  );
}
