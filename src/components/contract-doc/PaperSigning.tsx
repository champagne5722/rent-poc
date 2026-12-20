'use client';

// 新版文件頁的「紙本簽署」區塊（#1085，沿用 MIL-250、MIL-249 的規則，spec MIL-207）。只用 ReUI 的共用元件。
// 資料全部取自 GET /api/contracts/[id]/paper-signing。階段只有兩個待辦：
// - 待上傳掃描檔：列印用 PDF 的連結、上傳表單（檔案、簽署日、三項聲明）。上限與聲明的文字、版本取自 API 的 upload。
// - 待對方確認：每位對方一列，顯示狀態、期限、結果時間，能重發或作廢連結（都要先確認）。
// 確認連結的明碼只在上傳與重發的回應出現。畫面把它放在記憶體並寫明只顯示這一次，離開頁面就沒有第二次。平台不寄信。
// 畫面一律用「對方已確認」，不用「電子簽署」「已簽署」稱呼確認。傳錯檔沒有替換功能：撤回後複製成新草稿再重做。
// 失敗時寫出原因（固定句，不顯示伺服器原文）；結案之後只能查看。

import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from 'react';
import { useRouter } from 'next/navigation';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/ui/alert-dialog';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Checkbox } from '@/components/reui/ui/checkbox';
import { FieldError, FieldLegend, FieldSet } from '@/components/reui/ui/field';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/ui/table';
import { errorProps } from '@/components/field-error';
import {
  PAPER_SEAT_STATUS_LABELS,
  PAPER_SIGNING_TEXT,
  PAPER_STAGE_LABELS,
  maxMegabytes,
  type PaperSeatStatus,
} from '@/lib/labels/paper-signing-labels';
import { REQUEST_LINK_TEXT, copyRequestLink } from '@/lib/request-link/copy-request-link';
import { formatFullDate, formatRecordedAt } from '@/lib/labels/review-period-labels';
import { taipeiDateOf } from '@/lib/review-period';
import { reissueSeatLink, revokeConfirmationLink, uploadPaperScan, type PaperSeatData, type PaperStatusData, type PaperUploadData, type PaperWarningData } from './paper-signing-api';
import {
  confirmedCount,
  formatScanSize,
  isPaperStageOpen,
  mergeIssuedLinks,
  pruneIssuedLinks,
  seatActions,
  seatLabel,
  toIssuedLink,
  validateUploadForm,
  type IssuedLinkView,
  type UploadFormErrors,
} from './paper-signing-view';
import { usePaperSigning } from './usePaperSigning';

const CONFIRM_LINK_LABEL = '確認連結';

type UploadInfo = NonNullable<PaperStatusData['upload']>;
type Stage = PaperStatusData['stage'];

const STAGE_VARIANT: Record<Stage, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  awaiting_scan: 'outline',
  awaiting_confirmation: 'outline',
  completed: 'secondary',
  declined: 'destructive',
  voided: 'secondary',
};

// ---------------------------------------------------------------------------
// 上傳表單
// ---------------------------------------------------------------------------

export function PaperUploadForm({ contractId, upload, onUploaded }: { contractId: string; upload: UploadInfo; onUploaded: (data: PaperUploadData) => void }) {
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
  const [errors, setErrors] = useState<UploadFormErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [today] = useState(() => taipeiDateOf(new Date()));
  const maxMb = maxMegabytes(upload.max_bytes);

  const validate = (): UploadFormErrors => validateUploadForm({ file, signedOn, declarationsChecked: checked, today }, upload.max_bytes);

  const [confirmOpen, setConfirmOpen] = useState(false);

  // 送出先驗證，通過後開確認視窗；傳錯檔沒有替換功能，所以必須再次確認（ui.md 規則第 3 條）。
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setServerError(null);
    const found = validate();
    setErrors(found);
    if (found.file) return void fileRef.current?.focus();
    if (found.signedOn) return void dateRef.current?.focus();
    if (found.declarations) return void declRef.current?.querySelector<HTMLElement>('[role="checkbox"]')?.focus();
    if (!file) return;
    setConfirmOpen(true);
  };

  const uploadScan = async () => {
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
    <form className="flex max-w-xl flex-col gap-4" onSubmit={submit} noValidate aria-label={PAPER_SIGNING_TEXT.uploadTitle}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fileId}>{PAPER_SIGNING_TEXT.fileLabel}</Label>
        <Input
          ref={fileRef}
          id={fileId}
          name="file"
          type="file"
          accept="application/pdf,.pdf"
          disabled={saving}
          {...errorProps(Boolean(errors.file), `${fileId}-error`)}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            if (errors.file) setErrors((prev) => ({ ...prev, file: undefined }));
          }}
        />
        <p className="text-xs text-muted-foreground">{PAPER_SIGNING_TEXT.fileHelp(maxMb)}</p>
        {errors.file && <FieldError id={`${fileId}-error`}>{errors.file}</FieldError>}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={dateId}>{PAPER_SIGNING_TEXT.signedOnLabel}</Label>
        <Input
          ref={dateRef}
          id={dateId}
          name="signed_on"
          type="date"
          max={today}
          value={signedOn}
          disabled={saving}
          className="w-48"
          {...errorProps(Boolean(errors.signedOn), `${dateId}-error`)}
          onChange={(e) => {
            setSignedOn(e.target.value);
            if (errors.signedOn) setErrors((prev) => ({ ...prev, signedOn: undefined }));
          }}
        />
        <p className="text-xs text-muted-foreground">{PAPER_SIGNING_TEXT.signedOnHelp}</p>
        {errors.signedOn && <FieldError id={`${dateId}-error`}>{errors.signedOn}</FieldError>}
      </div>

      <FieldSet className="gap-2" aria-describedby={errors.declarations ? `${declId}-error` : undefined}>
        <FieldLegend variant="label">{PAPER_SIGNING_TEXT.declarationsLegend}</FieldLegend>
        <div ref={declRef} className="flex flex-col gap-2">
          {upload.declaration_texts.map((text, index) => {
            const boxId = `${declId}-${index}`;
            return (
              <div key={text} className="flex items-start gap-2">
                <Checkbox
                  id={boxId}
                  name={`declaration_${index + 1}`}
                  checked={checked[index] ?? false}
                  disabled={saving}
                  aria-required="true"
                  {...errorProps(Boolean(errors.declarations), `${declId}-error`)}
                  onCheckedChange={(next) => {
                    setChecked((prev) => prev.map((value, i) => (i === index ? next === true : value)));
                    if (errors.declarations) setErrors((prev) => ({ ...prev, declarations: undefined }));
                  }}
                />
                <Label htmlFor={boxId} className="min-h-6 items-center leading-snug">
                  {text}
                </Label>
              </div>
            );
          })}
        </div>
        {errors.declarations && <FieldError id={`${declId}-error`}>{errors.declarations}</FieldError>}
      </FieldSet>

      {serverError && <FieldError id={`${id}-server-error`}>{serverError}</FieldError>}

      <div>
        <Button type="submit" disabled={saving} aria-busy={saving}>
          {saving ? '上傳中…' : PAPER_SIGNING_TEXT.submit}
        </Button>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{PAPER_SIGNING_TEXT.uploadConfirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{PAPER_SIGNING_TEXT.uploadConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{PAPER_SIGNING_TEXT.uploadConfirmCancel}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void uploadScan()}>{PAPER_SIGNING_TEXT.uploadConfirmAction}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

// ---------------------------------------------------------------------------
// 確認連結（只顯示這一次）
// ---------------------------------------------------------------------------

export function IssuedLinks({ links, onCopy, headingRef }: { links: readonly IssuedLinkView[]; onCopy: (link: IssuedLinkView) => void; headingRef?: Ref<HTMLHeadingElement> }) {
  if (links.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      <h3 ref={headingRef} tabIndex={-1} className="text-sm font-medium outline-none">
        {PAPER_SIGNING_TEXT.linksTitle}
      </h3>
      <Alert>
        <AlertTitle>{PAPER_SIGNING_TEXT.linksOnce}</AlertTitle>
        <AlertDescription>{PAPER_SIGNING_TEXT.linksNoMail}</AlertDescription>
      </Alert>
      {links.map((link) => (
        <div key={link.confirmationId} className="flex flex-col gap-1.5">
          <p className="text-sm font-medium">{`${link.roleTitle} ${link.name}`}</p>
          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => onCopy(link)}>
              {REQUEST_LINK_TEXT.button(link.name, CONFIRM_LINK_LABEL)}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{`${PAPER_SIGNING_TEXT.linkExpires}：${formatRecordedAt(link.expiresAt)}`}</p>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 對方的確認狀態
// ---------------------------------------------------------------------------

const SEAT_VARIANT: Record<PaperSeatStatus, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  no_link: 'outline',
  pending: 'outline',
  expired: 'outline',
  confirmed: 'secondary',
  declined: 'destructive',
};

/** 重發與作廢都先確認：重發讓舊連結立刻失效，作廢讓對方不能再確認。 */
function ConfirmAction({ label, ariaLabel, title, destructive, disabled, onConfirm }: { label: string; ariaLabel: string; title: string; destructive?: boolean; disabled: boolean; onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant={destructive ? 'destructive' : 'outline'} disabled={disabled} aria-label={ariaLabel}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{ariaLabel}</AlertDialogTitle>
          <AlertDialogDescription>{title}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{PAPER_SIGNING_TEXT.confirmCancel}</AlertDialogCancel>
          <AlertDialogAction variant={destructive ? 'destructive' : 'default'} onClick={onConfirm}>
            {label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function PaperSeatsTable({ seats, busy, onReissue, onRevoke, readOnly = false }: { seats: readonly PaperSeatData[]; busy: string | null; onReissue: (seat: PaperSeatData) => void; onRevoke: (seat: PaperSeatData) => void; readOnly?: boolean }) {
  const time = (value: string | null) => formatRecordedAt(value) || PAPER_SIGNING_TEXT.noValue;
  if (seats.length === 0) return <p className="border-t py-3 text-sm text-muted-foreground">{PAPER_SIGNING_TEXT.empty}</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{PAPER_SIGNING_TEXT.colParty}</TableHead>
          <TableHead>{PAPER_SIGNING_TEXT.colStatus}</TableHead>
          <TableHead>{PAPER_SIGNING_TEXT.colExpires}</TableHead>
          <TableHead>{PAPER_SIGNING_TEXT.colOutcomeAt}</TableHead>
          {!readOnly && <TableHead>{PAPER_SIGNING_TEXT.colActions}</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {seats.map((seat) => {
          const status = seat.status as PaperSeatStatus;
          const actions = seatActions(status);
          return (
            <TableRow key={seat.signer_id}>
              <TableCell className="whitespace-normal break-words">{seatLabel(seat)}</TableCell>
              <TableCell>
                <Badge variant={SEAT_VARIANT[status]}>{PAPER_SEAT_STATUS_LABELS[status]}</Badge>
              </TableCell>
              <TableCell className="tabular-nums">{time(seat.expires_at)}</TableCell>
              <TableCell className="tabular-nums">{time(seat.outcome_at)}</TableCell>
              {!readOnly && (
                <TableCell>
                  <div className="flex flex-wrap gap-2">
                    {actions.includes('reissue') && (
                      <ConfirmAction label={PAPER_SIGNING_TEXT.reissue} ariaLabel={`${PAPER_SIGNING_TEXT.reissue}（${seatLabel(seat)}）`} title={PAPER_SIGNING_TEXT.reissueConfirm} disabled={busy !== null} onConfirm={() => onReissue(seat)} />
                    )}
                    {actions.includes('revoke') && (
                      <ConfirmAction destructive label={PAPER_SIGNING_TEXT.revoke} ariaLabel={`${PAPER_SIGNING_TEXT.revoke}（${seatLabel(seat)}）`} title={PAPER_SIGNING_TEXT.revokeConfirm} disabled={busy !== null} onConfirm={() => onRevoke(seat)} />
                    )}
                    {actions.length === 0 && <span className="text-muted-foreground">{PAPER_SIGNING_TEXT.noValue}</span>}
                  </div>
                </TableCell>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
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
  /** 最近一次操作的回饋（成功或失敗的一句話）。 */
  feedback?: { ok: boolean; message: string } | null;
  loadError?: string | null;
  onReload?: () => void;
  onUploaded: (data: PaperUploadData) => void;
  onCopy: (link: IssuedLinkView) => void;
  onReissue: (seat: PaperSeatData) => void;
  onRevoke: (seat: PaperSeatData) => void;
  headingRef?: Ref<HTMLHeadingElement>;
}

/** 區塊的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function PaperSigningBody({ contractId, status, issued, warnings, busy, feedback, loadError, onReload, onUploaded, onCopy, onReissue, onRevoke, headingRef }: PaperSigningBodyProps) {
  const stage = status.stage;
  const open = isPaperStageOpen(stage);
  return (
    <section aria-label={PAPER_SIGNING_TEXT.title} className="flex flex-col gap-3">
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">{PAPER_SIGNING_TEXT.title}</h2>
        <Badge variant={STAGE_VARIANT[stage]}>{PAPER_STAGE_LABELS[stage]}</Badge>
      </div>
      {loadError && (
        <Alert variant="destructive">
          <AlertTitle>{loadError}</AlertTitle>
          {onReload && (
            <AlertDescription>
              <Button type="button" size="sm" variant="outline" onClick={onReload}>
                {PAPER_SIGNING_TEXT.reload}
              </Button>
            </AlertDescription>
          )}
        </Alert>
      )}
      {warnings.map((warning) => (
        <Alert key={warning.code}>
          <AlertTitle>{warning.message}</AlertTitle>
        </Alert>
      ))}
      {status.event_resend === 'failed' && (
        <Alert>
          <AlertTitle>{PAPER_SIGNING_TEXT.eventResendFailed}</AlertTitle>
        </Alert>
      )}
      {feedback && (
        <p role={feedback.ok ? 'status' : 'alert'} className={feedback.ok ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}>
          {feedback.message}
        </p>
      )}
      <IssuedLinks links={issued} onCopy={onCopy} headingRef={headingRef} />

      {stage === 'awaiting_scan' && status.upload && (
        <div className="flex flex-col gap-3">
          <p className="text-sm">{PAPER_SIGNING_TEXT.scanIntro}</p>
          <div>
            <Button asChild size="sm" variant="outline">
              <a href={`/api/contracts/${contractId}/pdf`} target="_blank" rel="noopener noreferrer">
                {PAPER_SIGNING_TEXT.downloadPdf}
              </a>
            </Button>
          </div>
          <h3 className="text-sm font-medium">{PAPER_SIGNING_TEXT.uploadTitle}</h3>
          <PaperUploadForm contractId={contractId} upload={status.upload} onUploaded={onUploaded} />
        </div>
      )}

      {stage === 'awaiting_confirmation' && <p className="text-sm">{PAPER_SIGNING_TEXT.seatsSummary(confirmedCount(status.seats), status.seats.length)}</p>}
      {stage === 'completed' && <p className="text-sm">{PAPER_SIGNING_TEXT.completed}</p>}
      {stage === 'declined' && <p className="text-sm">{PAPER_SIGNING_TEXT.declined}</p>}
      {stage === 'voided' && <p className="text-sm">{PAPER_SIGNING_TEXT.voided}</p>}

      {status.signing && stage !== 'awaiting_scan' && (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{PAPER_SIGNING_TEXT.scanTitle}</h3>
          <dl className="grid grid-cols-[7em_1fr] gap-y-1 border-t pt-2 text-sm">
            <dt className="text-muted-foreground">{PAPER_SIGNING_TEXT.scanSignedOn}</dt>
            <dd>{formatFullDate(status.signing.signed_on)}</dd>
            <dt className="text-muted-foreground">{PAPER_SIGNING_TEXT.scanUploadedAt}</dt>
            <dd className="tabular-nums">{formatRecordedAt(status.signing.uploaded_at) || PAPER_SIGNING_TEXT.noValue}</dd>
            <dt className="text-muted-foreground">{PAPER_SIGNING_TEXT.scanSize}</dt>
            <dd className="tabular-nums">{formatScanSize(status.signing.scan_byte_size)}</dd>
          </dl>
        </div>
      )}

      {stage !== 'awaiting_scan' && status.seats.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{PAPER_SIGNING_TEXT.seatsTitle}</h3>
          <PaperSeatsTable seats={status.seats} busy={busy} onReissue={onReissue} onRevoke={onRevoke} readOnly={!open} />
        </div>
      )}

      {open && <p className="text-xs text-muted-foreground">{PAPER_SIGNING_TEXT.wrongFile}</p>}
    </section>
  );
}

/** 文件頁用的容器：處理上傳、重發、作廢、複製，並保管只顯示一次的連結。不是紙本簽署的合約不畫任何東西。 */
export default function PaperSigning({ contractId }: { contractId: string }) {
  const router = useRouter();
  const { state, reload } = usePaperSigning(contractId, () => router.refresh());
  const [issued, setIssued] = useState<IssuedLinkView[]>([]);
  const [warnings, setWarnings] = useState<PaperWarningData[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const focusLinks = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const status = state.kind === 'paper' ? state.status : state.kind === 'error' ? state.status : null;
  const visibleLinks = status ? pruneIssuedLinks(issued, status) : issued;

  // 新連結出現後，焦點移到「確認連結」標題，讓鍵盤與讀屏使用者知道連結在哪
  const linkKey = visibleLinks.map((link) => link.confirmationId).join(',');
  useEffect(() => {
    if (focusLinks.current && linkKey !== '') {
      headingRef.current?.focus();
      focusLinks.current = false;
    }
  }, [linkKey]);

  if (!status) {
    if (state.kind !== 'error') return null;
    return (
      <section aria-label={PAPER_SIGNING_TEXT.title} className="flex flex-col gap-3">
        <h2 className="min-h-9 text-sm font-medium leading-9">{PAPER_SIGNING_TEXT.title}</h2>
        <Alert variant="destructive">
          <AlertTitle>{state.message}</AlertTitle>
          <AlertDescription>
            <Button type="button" size="sm" variant="outline" onClick={() => void reload()}>
              {PAPER_SIGNING_TEXT.reload}
            </Button>
          </AlertDescription>
        </Alert>
      </section>
    );
  }

  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  const refresh = async () => {
    const fresh = await reload();
    if (fresh) setIssued((current) => pruneIssuedLinks(current, fresh));
  };

  const handleUploaded = async (data: PaperUploadData) => {
    setWarnings(data.warnings);
    setIssued((current) => mergeIssuedLinks(current, data.links.map((link) => toIssuedLink(origin, link))));
    focusLinks.current = true;
    setFeedback({ ok: true, message: PAPER_SIGNING_TEXT.uploadDone });
    await refresh();
  };

  const handleCopy = async (link: IssuedLinkView) => {
    // 不顯示網址：複製失敗時給再試一次的指引，不要使用者選取網址
    const outcome = await copyRequestLink(link.url, link.name, CONFIRM_LINK_LABEL);
    setFeedback(outcome);
  };

  const handleReissue = async (seat: PaperSeatData) => {
    setBusy(`reissue:${seat.signer_id}`);
    setFeedback(null);
    const result = await reissueSeatLink(contractId, seat.signer_id);
    if (!result.ok) {
      setFeedback({ ok: false, message: result.message });
      await refresh();
      setBusy(null);
      return;
    }
    setIssued((current) => mergeIssuedLinks(current, [toIssuedLink(origin, result.data)]));
    focusLinks.current = true;
    setFeedback({ ok: true, message: PAPER_SIGNING_TEXT.reissueDone });
    await refresh();
    setBusy(null);
  };

  const handleRevoke = async (seat: PaperSeatData) => {
    if (!seat.confirmation_id) return;
    setBusy(`revoke:${seat.signer_id}`);
    setFeedback(null);
    const result = await revokeConfirmationLink(contractId, seat.confirmation_id);
    setFeedback(result.ok ? { ok: true, message: PAPER_SIGNING_TEXT.revokeDone } : { ok: false, message: result.message });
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
      feedback={feedback}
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
