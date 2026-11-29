'use client';

// 合約詳情的「紙本簽署」區塊（MIL-250 畫面段甲，spec MIL-207、ADR-0032）。
// 資料全部取自 GET /api/contracts/[id]/paper-signing。階段只有兩個待辦：
// - 待上傳掃描檔：列印用 PDF 的下載連結、上傳表單（檔案、簽署日、三項聲明）。上限與聲明的文字、版本取自 API 的 upload。
// - 待對方確認：每位對方一列，顯示狀態、期限、結果時間，能重發或作廢連結。
// 確認連結的明碼只在上傳與重發的回應出現。畫面把它放在記憶體並寫明只顯示這一次，離開頁面就沒有第二次。平台不寄信。
// 畫面與提示一律用「對方已確認」，不用「電子簽署」「已簽署」稱呼確認。
// 傳錯檔沒有替換功能：撤回後複製成新草稿再重做。

import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from 'react';
import { Alert, App as AntApp, Button, Card, Checkbox, Descriptions, Flex, Input, Popconfirm, Table, Tag, Typography, type TableColumnsType } from 'antd';
import { CopyOutlined, DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  PAPER_SEAT_STATUS_COLORS,
  PAPER_SEAT_STATUS_LABELS,
  PAPER_STAGE_COLORS,
  PAPER_SIGNING_TEXT,
  PAPER_STAGE_LABELS,
  PAPER_UPLOAD_FIELD_ERRORS,
  maxMegabytes,
  type PaperSeatStatus,
} from '@/lib/labels/paper-signing-labels';
import { formatFullDate, formatRecordedAt } from '@/lib/labels/review-period-labels';
import { taipeiDateOf } from '@/lib/review-period';
import {
  reissueSeatLink,
  revokeConfirmationLink,
  uploadPaperScan,
  type PaperSeatData,
  type PaperStatusData,
  type PaperUploadData,
  type PaperWarningData,
} from './paper-signing-api';
import {
  confirmedCount,
  formatScanSize,
  isPaperStageOpen,
  mergeIssuedLinks,
  pruneIssuedLinks,
  scanFileIssue,
  seatActions,
  seatLabel,
  toIssuedLink,
  type IssuedLinkView,
} from './paper-signing-view';
import type { PaperSigningHandle } from './usePaperSigning';
import styles from './paper-signing.module.css';

type UploadInfo = NonNullable<PaperStatusData['upload']>;

// ---------------------------------------------------------------------------
// 上傳表單
// ---------------------------------------------------------------------------

interface UploadErrors {
  file?: string;
  signedOn?: string;
  declarations?: string;
}

export interface PaperUploadFormProps {
  contractId: string;
  upload: UploadInfo;
  onUploaded: (data: PaperUploadData) => void;
}

/** 上傳表單。欄位錯誤在按下送出後才顯示，輸入中只清除已出現的錯誤。送出失敗時焦點移到第一個錯誤欄位。 */
export function PaperUploadForm({ contractId, upload, onUploaded }: PaperUploadFormProps) {
  const id = useId();
  const fileId = `${id}-file`;
  const dateId = `${id}-date`;
  const declId = `${id}-decl`;
  const fileRef = useRef<HTMLInputElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const declRef = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [signedOn, setSignedOn] = useState('');
  const [checked, setChecked] = useState<boolean[]>(() => upload.declaration_texts.map(() => false));
  const [errors, setErrors] = useState<UploadErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [today] = useState(() => taipeiDateOf(new Date()));
  const maxMb = maxMegabytes(upload.max_bytes);

  const validate = (): UploadErrors => {
    const next: UploadErrors = {};
    const issue = scanFileIssue(file, upload.max_bytes);
    if (issue) next.file = issue === 'fileTooLarge' ? PAPER_UPLOAD_FIELD_ERRORS.fileTooLarge(maxMb) : PAPER_UPLOAD_FIELD_ERRORS[issue];
    if (!signedOn) next.signedOn = PAPER_UPLOAD_FIELD_ERRORS.signedOnRequired;
    else if (signedOn > today) next.signedOn = PAPER_UPLOAD_FIELD_ERRORS.signedOnFuture;
    if (!checked.every(Boolean)) next.declarations = PAPER_UPLOAD_FIELD_ERRORS.declarationsRequired;
    return next;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setServerError(null);
    const found = validate();
    setErrors(found);
    if (found.file) return void fileRef.current?.focus();
    if (found.signedOn) return void dateRef.current?.focus();
    if (found.declarations) return void declRef.current?.querySelector('input')?.focus();
    if (!file) return;
    setSaving(true);
    const result = await uploadPaperScan(contractId, { file, signedOn, declarationVersion: upload.declaration_version });
    setSaving(false);
    if (!result.ok) {
      setServerError(result.message);
      return;
    }
    onUploaded(result.data);
  };

  return (
    <form className={styles.form} onSubmit={(event) => void submit(event)} noValidate aria-label={PAPER_SIGNING_TEXT.uploadTitle}>
      <div className={styles.field}>
        <label htmlFor={fileId} className={styles.label}>
          {PAPER_SIGNING_TEXT.fileLabel}
        </label>
        <input
          ref={fileRef}
          id={fileId}
          name="file"
          type="file"
          accept="application/pdf,.pdf"
          className={styles.fileInput}
          aria-invalid={errors.file ? true : undefined}
          aria-describedby={errors.file ? `${fileId}-error` : `${fileId}-help`}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            if (errors.file) setErrors((prev) => ({ ...prev, file: undefined }));
          }}
        />
        <Typography.Text id={`${fileId}-help`} type="secondary" className="type-caption">
          {PAPER_SIGNING_TEXT.fileHelp(maxMb)}
        </Typography.Text>
        {errors.file && (
          <p id={`${fileId}-error`} role="alert" className={styles.error}>
            {errors.file}
          </p>
        )}
      </div>

      <div className={styles.field}>
        <label htmlFor={dateId} className={styles.label}>
          {PAPER_SIGNING_TEXT.signedOnLabel}
        </label>
        <Input
          ref={(node) => {
            dateRef.current = node?.input ?? null;
          }}
          id={dateId}
          name="signed_on"
          type="date"
          max={today}
          value={signedOn}
          className={styles.dateInput}
          status={errors.signedOn ? 'error' : undefined}
          aria-invalid={errors.signedOn ? true : undefined}
          aria-describedby={errors.signedOn ? `${dateId}-error` : `${dateId}-help`}
          onChange={(event) => {
            setSignedOn(event.target.value);
            if (errors.signedOn) setErrors((prev) => ({ ...prev, signedOn: undefined }));
          }}
        />
        <Typography.Text id={`${dateId}-help`} type="secondary" className="type-caption">
          {PAPER_SIGNING_TEXT.signedOnHelp}
        </Typography.Text>
        {errors.signedOn && (
          <p id={`${dateId}-error`} role="alert" className={styles.error}>
            {errors.signedOn}
          </p>
        )}
      </div>

      <fieldset className={styles.declarations} aria-describedby={errors.declarations ? `${declId}-error` : undefined}>
        <legend className={styles.legend}>{PAPER_SIGNING_TEXT.declarationsLegend}</legend>
        <div ref={declRef} className={styles.declarationList}>
          {upload.declaration_texts.map((text, index) => (
            <Checkbox
              key={text}
              name={`declaration_${index + 1}`}
              checked={checked[index] ?? false}
              onChange={(event) => {
                setChecked((prev) => prev.map((value, i) => (i === index ? event.target.checked : value)));
                if (errors.declarations) setErrors((prev) => ({ ...prev, declarations: undefined }));
              }}
            >
              {text}
            </Checkbox>
          ))}
        </div>
        {errors.declarations && (
          <p id={`${declId}-error`} role="alert" className={styles.error}>
            {errors.declarations}
          </p>
        )}
      </fieldset>

      {serverError && <Alert type="error" showIcon title={serverError} />}

      <Button type="primary" htmlType="submit" loading={saving} className={styles.submit}>
        {PAPER_SIGNING_TEXT.submit}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// 確認連結（只顯示這一次）
// ---------------------------------------------------------------------------

export interface IssuedLinksProps {
  links: readonly IssuedLinkView[];
  onCopy: (link: IssuedLinkView) => void;
  headingRef?: Ref<HTMLHeadingElement>;
}

export function IssuedLinks({ links, onCopy, headingRef }: IssuedLinksProps) {
  if (links.length === 0) return null;
  return (
    <Flex vertical gap="middle">
      <h3 ref={headingRef} tabIndex={-1} className={`type-section-title ${styles.linksHeading}`}>
        {PAPER_SIGNING_TEXT.linksTitle}
      </h3>
      <Alert type="warning" showIcon title={PAPER_SIGNING_TEXT.linksOnce} description={PAPER_SIGNING_TEXT.linksNoMail} />
      {links.map((link) => (
        <Flex key={link.confirmationId} vertical gap="small">
          <Typography.Text strong>{`${link.roleTitle} ${link.name}`}</Typography.Text>
          <div className={styles.linkRow}>
            <div className={styles.linkBody}>
              <code className={styles.linkUrl}>{link.url}</code>
            </div>
            <Button icon={<CopyOutlined />} aria-label={`${PAPER_SIGNING_TEXT.copy}（${link.roleTitle} ${link.name}）`} onClick={() => onCopy(link)}>
              {PAPER_SIGNING_TEXT.copy}
            </Button>
          </div>
          <Typography.Text type="secondary" className="type-caption">
            {`${PAPER_SIGNING_TEXT.linkExpires}：${formatRecordedAt(link.expiresAt)}`}
          </Typography.Text>
        </Flex>
      ))}
    </Flex>
  );
}

// ---------------------------------------------------------------------------
// 對方的確認狀態
// ---------------------------------------------------------------------------

export interface PaperSeatsTableProps {
  seats: readonly PaperSeatData[];
  /** 進行中的動作，格式是「動作:編號」。進行中時全部按鈕停用。 */
  busy: string | null;
  onReissue: (seat: PaperSeatData) => void;
  onRevoke: (seat: PaperSeatData) => void;
  /** 結案（完成、已否認、已撤回）之後只能查看：不顯示操作欄。 */
  readOnly?: boolean;
}

export function PaperSeatsTable({ seats, busy, onReissue, onRevoke, readOnly = false }: PaperSeatsTableProps) {
  const time = (value: string | null) => formatRecordedAt(value) || PAPER_SIGNING_TEXT.noValue;
  const columns: TableColumnsType<PaperSeatData> = [
        { title: PAPER_SIGNING_TEXT.colParty, key: 'party', render: (_: unknown, seat) => seatLabel(seat) },
        {
          title: PAPER_SIGNING_TEXT.colStatus,
          key: 'status',
          render: (_: unknown, seat) => (
            <Tag color={PAPER_SEAT_STATUS_COLORS[seat.status as PaperSeatStatus]}>{PAPER_SEAT_STATUS_LABELS[seat.status as PaperSeatStatus]}</Tag>
          ),
        },
        { title: PAPER_SIGNING_TEXT.colExpires, key: 'expires', render: (_: unknown, seat) => time(seat.expires_at) },
        { title: PAPER_SIGNING_TEXT.colOutcomeAt, key: 'outcome', render: (_: unknown, seat) => time(seat.outcome_at) },
        ...(readOnly ? [] : [
        {
          title: PAPER_SIGNING_TEXT.colActions,
          key: 'actions',
          render: (_: unknown, seat: PaperSeatData) => {
            const actions = seatActions(seat.status as PaperSeatStatus);
            return (
              <Flex gap="small" wrap="wrap">
                {actions.includes('reissue') && (
                  <Popconfirm
                    title={PAPER_SIGNING_TEXT.reissueConfirm}
                    okText={PAPER_SIGNING_TEXT.confirmOk}
                    cancelText={PAPER_SIGNING_TEXT.confirmCancel}
                    onConfirm={() => onReissue(seat)}
                  >
                    <Button type="link" size="small" disabled={busy !== null} aria-label={`${PAPER_SIGNING_TEXT.reissue}（${seatLabel(seat)}）`}>
                      {PAPER_SIGNING_TEXT.reissue}
                    </Button>
                  </Popconfirm>
                )}
                {actions.includes('revoke') && (
                  <Popconfirm
                    title={PAPER_SIGNING_TEXT.revokeConfirm}
                    okText={PAPER_SIGNING_TEXT.confirmOk}
                    cancelText={PAPER_SIGNING_TEXT.confirmCancel}
                    onConfirm={() => onRevoke(seat)}
                  >
                    <Button type="link" size="small" danger disabled={busy !== null} aria-label={`${PAPER_SIGNING_TEXT.revoke}（${seatLabel(seat)}）`}>
                      {PAPER_SIGNING_TEXT.revoke}
                    </Button>
                  </Popconfirm>
                )}
                {actions.length === 0 && <Typography.Text type="secondary">{PAPER_SIGNING_TEXT.noValue}</Typography.Text>}
              </Flex>
            );
          },
        },
        ]),
  ];
  return (
    <Table<PaperSeatData>
      className={styles.seatsTable}
      size="middle"
      rowKey="signer_id"
      pagination={false}
      scroll={{ x: 'max-content' }}
      locale={{ emptyText: PAPER_SIGNING_TEXT.empty }}
      dataSource={[...seats]}
      columns={columns}
    />
  );
}

// ---------------------------------------------------------------------------
// 區塊本體
// ---------------------------------------------------------------------------

export interface PaperSigningBodyProps {
  contractId: string;
  status: PaperStatusData;
  /** 這次頁面停留中發出的連結。 */
  issued: readonly IssuedLinkView[];
  /** 上傳回應的警示，不擋。 */
  warnings: readonly PaperWarningData[];
  busy: string | null;
  /** 讀取失敗的文字。有值時顯示在區塊頂端，並提供重新讀取。 */
  loadError?: string | null;
  onReload?: () => void;
  onUploaded: (data: PaperUploadData) => void;
  onCopy: (link: IssuedLinkView) => void;
  onReissue: (seat: PaperSeatData) => void;
  onRevoke: (seat: PaperSeatData) => void;
  headingRef?: Ref<HTMLHeadingElement>;
}

/** 區塊的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function PaperSigningBody({
  contractId,
  status,
  issued,
  warnings,
  busy,
  loadError,
  onReload,
  onUploaded,
  onCopy,
  onReissue,
  onRevoke,
  headingRef,
}: PaperSigningBodyProps) {
  const stage = status.stage as keyof typeof PAPER_STAGE_LABELS;
  const open = isPaperStageOpen(status.stage);
  return (
    <Card
      size="small"
      title={PAPER_SIGNING_TEXT.title}
      extra={<Tag color={PAPER_STAGE_COLORS[stage]}>{PAPER_STAGE_LABELS[stage]}</Tag>}
    >
      <Flex vertical gap="middle">
        {loadError && (
          <Alert
            type="error"
            showIcon
            title={loadError}
            action={
              onReload ? (
                <Button size="small" icon={<ReloadOutlined />} onClick={onReload}>
                  {PAPER_SIGNING_TEXT.reload}
                </Button>
              ) : undefined
            }
          />
        )}
        {warnings.map((warning) => (
          <Alert key={warning.code} type="warning" showIcon title={warning.message} />
        ))}
        {status.event_resend === 'failed' && <Alert type="warning" showIcon title={PAPER_SIGNING_TEXT.eventResendFailed} />}
        <IssuedLinks links={issued} onCopy={onCopy} headingRef={headingRef} />

        {stage === 'awaiting_scan' && status.upload && (
          <Flex vertical gap="middle">
            <Typography.Text>{PAPER_SIGNING_TEXT.scanIntro}</Typography.Text>
            <div>
              <Button icon={<DownloadOutlined />} href={`/api/contracts/${contractId}/pdf`} target="_blank" rel="noopener noreferrer">
                {PAPER_SIGNING_TEXT.downloadPdf}
              </Button>
            </div>
            <h3 className="type-section-title">{PAPER_SIGNING_TEXT.uploadTitle}</h3>
            <PaperUploadForm contractId={contractId} upload={status.upload} onUploaded={onUploaded} />
          </Flex>
        )}

        {stage === 'awaiting_confirmation' && (
          <Typography.Text>{PAPER_SIGNING_TEXT.seatsSummary(confirmedCount(status.seats), status.seats.length)}</Typography.Text>
        )}
        {stage === 'completed' && <Typography.Text>{PAPER_SIGNING_TEXT.completed}</Typography.Text>}
        {stage === 'declined' && <Typography.Text>{PAPER_SIGNING_TEXT.declined}</Typography.Text>}
        {stage === 'voided' && <Typography.Text>{PAPER_SIGNING_TEXT.voided}</Typography.Text>}

        {status.signing && stage !== 'awaiting_scan' && (
          <Flex vertical gap="small">
            <h3 className="type-section-title">{PAPER_SIGNING_TEXT.scanTitle}</h3>
            <Descriptions
              column={1}
              size="small"
              items={[
                { key: 'signedOn', label: PAPER_SIGNING_TEXT.scanSignedOn, children: formatFullDate(status.signing.signed_on) },
                { key: 'uploadedAt', label: PAPER_SIGNING_TEXT.scanUploadedAt, children: formatRecordedAt(status.signing.uploaded_at) || PAPER_SIGNING_TEXT.noValue },
                { key: 'size', label: PAPER_SIGNING_TEXT.scanSize, children: formatScanSize(status.signing.scan_byte_size) },
              ]}
            />
          </Flex>
        )}

        {stage !== 'awaiting_scan' && status.seats.length > 0 && (
          <Flex vertical gap="small">
            <h3 className="type-section-title">{PAPER_SIGNING_TEXT.seatsTitle}</h3>
            <PaperSeatsTable seats={status.seats} busy={busy} onReissue={onReissue} onRevoke={onRevoke} readOnly={!open} />
          </Flex>
        )}

        {open && (
          <Typography.Text type="secondary" className="type-caption">
            {PAPER_SIGNING_TEXT.wrongFile}
          </Typography.Text>
        )}
      </Flex>
    </Card>
  );
}

export interface PaperSigningSectionProps {
  contractId: string;
  handle: PaperSigningHandle;
}

/** 合約詳情用的容器：處理上傳、重發、作廢、複製，並保管只顯示一次的連結。不是紙本簽署的合約不畫任何東西。 */
export default function PaperSigningSection({ contractId, handle }: PaperSigningSectionProps) {
  const { message } = AntApp.useApp();
  const { state, reload } = handle;
  const [issued, setIssued] = useState<IssuedLinkView[]>([]);
  const [warnings, setWarnings] = useState<PaperWarningData[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const focusLinks = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const status = state.kind === 'paper' ? state.status : state.kind === 'error' ? state.status : null;
  // 只顯示仍然有效的連結：作廢、已確認、已否認、被新連結取代的都不顯示
  const visibleLinks = status ? pruneIssuedLinks(issued, status) : issued;

  // 新連結出現後，焦點移到「確認連結」標題，讓鍵盤與讀屏使用者知道連結在哪
  useEffect(() => {
    if (focusLinks.current && visibleLinks.length > 0) {
      headingRef.current?.focus();
      focusLinks.current = false;
    }
  }, [visibleLinks.length]);

  if (!status) {
    if (state.kind !== 'error') return null;
    return (
      <Card size="small" title={PAPER_SIGNING_TEXT.title}>
        <Alert
          type="error"
          showIcon
          title={state.message}
          action={
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void reload()}>
              {PAPER_SIGNING_TEXT.reload}
            </Button>
          }
        />
      </Card>
    );
  }

  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  /** 重讀狀態，並把記憶體裡已失效的連結拿掉。 */
  const refresh = async () => {
    const fresh = await reload();
    if (fresh) setIssued((current) => pruneIssuedLinks(current, fresh));
  };

  const handleUploaded = async (data: PaperUploadData) => {
    setWarnings(data.warnings);
    setIssued((current) => mergeIssuedLinks(current, data.links.map((link) => toIssuedLink(origin, link))));
    focusLinks.current = true;
    message.success(PAPER_SIGNING_TEXT.uploadDone);
    await refresh();
  };

  const handleCopy = async (link: IssuedLinkView) => {
    try {
      await navigator.clipboard.writeText(link.url);
      message.success(PAPER_SIGNING_TEXT.copied);
    } catch {
      message.error(PAPER_SIGNING_TEXT.copyFailed);
    }
  };

  const handleReissue = async (seat: PaperSeatData) => {
    setBusy(`reissue:${seat.signer_id}`);
    const result = await reissueSeatLink(contractId, seat.signer_id);
    if (!result.ok) {
      message.error(result.message);
      // 席位的狀態可能已經變了（例如對方剛好確認），重讀讓畫面對上伺服端
      await refresh();
      setBusy(null);
      return;
    }
    setIssued((current) => mergeIssuedLinks(current, [toIssuedLink(origin, result.data)]));
    focusLinks.current = true;
    message.success(PAPER_SIGNING_TEXT.reissueDone);
    await refresh();
    setBusy(null);
  };

  const handleRevoke = async (seat: PaperSeatData) => {
    if (!seat.confirmation_id) return;
    setBusy(`revoke:${seat.signer_id}`);
    const result = await revokeConfirmationLink(contractId, seat.confirmation_id);
    if (result.ok) message.success(PAPER_SIGNING_TEXT.revokeDone);
    else message.error(result.message);
    await refresh();
    setBusy(null);
  };

  return (
    <PaperSigningBody
      contractId={contractId}
      status={status}
      issued={visibleLinks}
      warnings={warnings}
      busy={busy}
      loadError={state.kind === 'error' ? state.message : null}
      onReload={() => void reload()}
      onUploaded={(data) => void handleUploaded(data)}
      onCopy={(link) => void handleCopy(link)}
      onReissue={(seat) => void handleReissue(seat)}
      onRevoke={(seat) => void handleRevoke(seat)}
      headingRef={headingRef}
    />
  );
}
