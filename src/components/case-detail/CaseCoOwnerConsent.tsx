'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Checkbox } from '@/components/reui/ui/checkbox';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/reui/ui/radio-group';
import { errorProps } from '@/components/field-error';
import { loadConsentList, loadRoster, postNotice, postUpload, postWithdraw } from './co-owner-consent-api';
import { createRosterReader, ROSTER_RELOADING_TEXT, ROSTER_RETRY_FAILED_TEXT, rosterRereadEffect } from './roster-reread';
import { CASE_CO_OWNER_TEXT, CO_OWNER_GAP_TEXT, coOwnerRowsOf, uploadErrorsOf, type UploadErrors } from '@/lib/case-detail/co-owner-consent';
import type { CaseDetailCoOwnerConsent } from '@/lib/case-detail/view';
import {
  COVERED_FIELD_EXTRA,
  COVERED_FIELD_LABEL,
  CONSENT_FILE_ACCEPT,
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
  PANEL_LOAD_FAILED_TEXT,
  PENDING_BLOCK_TEXT,
  RELOAD_LABEL,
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
  fileRuleText,
  kindHint,
  notCountedNote,
  ruleLines,
  summaryHeadline,
  summaryItems,
  templateDownload,
  type ConsentRowView,
} from '@/lib/co-owner-consent/panel-text';
import { hasNoticeVersion } from '@/lib/labels/consent-notice-labels';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { statusPresentation } from '@/lib/status-presentation';
import type { CoOwnerConsentKind, CoOwnerConsentList, PropertyOwnershipRoster } from '@/lib/types';
import { DANGER_TRIGGER } from '@/components/workspace/danger-trigger';

// 案件詳情概況的「共有人同意」區（#1052，規格 #1029，#957 的畫面部分，ADR-0097）。三種樣子由載入時的資料形狀決定（lib/case-detail/view 的 CaseDetailCoOwnerConsent）：
// - manage：屋主主辦的案件。讀告知並表態、選文件種類與涵蓋的共有人、上傳、撤下，看票數與每位共有人一列（遮罩姓名），看平台核對的結果。
//   用既有的 /api/contracts/[id]/co-owner-consents 與底下的路徑（co-owner-consent-api.ts），文字與規則沿用 lib/co-owner-consent/panel-text.ts。
//   送簽之後同意書不可改：沒有告知、上傳與撤下。撤下不可逆，先開確認視窗。內容未完成時不送出，錯誤文字用 aria-describedby 關聯到欄位。
// - status：業者主辦的案件。只有完成了沒有與原因；元件拿不到票數、姓名與列號。
// - owner_member：屋主在業者主辦的案件。完成了沒有、原因，與到申請詳情的連結。
// 舊版面板 components/ownership/CoOwnerConsentPanel.tsx（antd）仍給申請詳情用，這裡不改它。
// 主要按鈕：上傳按鈕在「下一步」沒有別的主要動作時是 primary（primary 屬性），否則是 outline；每個畫面至多一顆。

function SectionHead({ met }: { met: boolean | null }) {
  return (
    <div className="flex min-h-9 items-center gap-2 text-sm">
      <h2 className="font-medium">{CASE_CO_OWNER_TEXT.title}</h2>
      <Badge variant="outline">{met === true ? CASE_CO_OWNER_TEXT.metBadge : met === null ? CASE_CO_OWNER_TEXT.unknownBadge : CASE_CO_OWNER_TEXT.notMetBadge}</Badge>
    </div>
  );
}

/** 完成了沒有與原因。三種原因分開寫，來源是 coOwnerGapOf。 */
function GapLine({ met, gap }: { met: boolean | null; gap: keyof typeof CO_OWNER_GAP_TEXT | null }) {
  if (met === true) return <p role="status" className="break-words">{CASE_CO_OWNER_TEXT.metText}</p>;
  return gap ? (
    <p role="status" className="break-words font-medium">
      {CO_OWNER_GAP_TEXT[gap]}
    </p>
  ) : null;
}

function StatusOnly({ view }: { view: Exclude<CaseDetailCoOwnerConsent, { mode: 'manage' }> }) {
  return (
    <section id={PANEL_ANCHOR_ID} aria-label={CASE_CO_OWNER_TEXT.title}>
      <SectionHead met={view.met} />
      <div className="flex flex-col gap-2 border-t py-3 text-sm">
        <GapLine met={view.met} gap={view.gap} />
        {/* 說明只在斷定缺同意書時才寫：原因不明或不是缺同意書時，不得斷定同意書由屋主補上 */}
        {view.gap === 'consent_missing' && <p className="break-words text-muted-foreground">{view.mode === 'owner_member' ? CASE_CO_OWNER_TEXT.ownerMemberNote : CASE_CO_OWNER_TEXT.statusNote}</p>}
        {view.mode === 'owner_member' && view.met !== true && (
          <div>
            <Link href={view.requestId ? `/requests/${encodeURIComponent(view.requestId)}` : '/requests'} className="inline-flex min-h-6 items-center underline underline-offset-2">
              {view.requestId ? (view.gap === 'consent_missing' ? CASE_CO_OWNER_TEXT.requestLink : CASE_CO_OWNER_TEXT.requestCheckLink) : CASE_CO_OWNER_TEXT.requestListLink}
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}

type PanelStatus = 'loading' | 'ready' | 'hidden' | 'failed';
type NoticeAnswer = 'none' | 'agree' | 'object';

export interface CaseCoOwnerConsentProps {
  view: CaseDetailCoOwnerConsent;
  /** 伺服器端渲染與測試用：帶入就不在掛載後讀取。 */
  initial?: { list: CoOwnerConsentList; roster?: PropertyOwnershipRoster | null };
  /** 案件詳情沒有別的主要動作時，上傳按鈕是 primary。預設是。 */
  primary?: boolean;
}

export default function CaseCoOwnerConsent({ view, initial, primary = true }: CaseCoOwnerConsentProps) {
  if (view.mode !== 'manage') return <StatusOnly view={view} />;
  return <ManagePanel view={view} initial={initial} primary={primary} />;
}

function ManagePanel({ view, initial, primary }: { view: Extract<CaseDetailCoOwnerConsent, { mode: 'manage' }>; initial: CaseCoOwnerConsentProps['initial']; primary: boolean }) {
  const { contractId, propertyId } = view;
  const ids = { file: useId(), covered: useId(), fileError: useId(), coveredError: useId(), kind: useId() };
  const [list, setList] = useState<CoOwnerConsentList | null>(initial?.list ?? null);
  const [status, setStatus] = useState<PanelStatus>(initial ? 'ready' : 'loading');
  const [roster, setRoster] = useState<PropertyOwnershipRoster | null>(initial?.roster ?? null);
  const [rosterFailed, setRosterFailed] = useState(false);
  // 重讀所有權部（#1216）：讀取中、連續失敗次數、名單有變的提示；讀取器負責丟掉較晚回來的舊結果
  const [reader] = useState(() => createRosterReader());
  const [rereading, setRereading] = useState(false);
  const [rereadAttempts, setRereadAttempts] = useState(0);
  const [rosterNotice, setRosterNotice] = useState<string | null>(null);
  const [answer, setAnswer] = useState<NoticeAnswer>('none');
  const [noticeBusy, setNoticeBusy] = useState<NoticeAnswer | null>(null);
  const [noticeError, setNoticeError] = useState<string | null>(null);
  const [kind, setKind] = useState<CoOwnerConsentKind>('consent_letter');
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [covered, setCovered] = useState<number[]>([]);
  const [errors, setErrors] = useState<UploadErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await loadConsentList(contractId);
    if (result.ok) {
      setList(result.value);
      setStatus('ready');
    } else setStatus(result.hidden ? 'hidden' : 'failed');
  }, [contractId]);

  const skipFirst = useRef(initial !== undefined);
  useEffect(() => {
    if (skipFirst.current) {
      skipFirst.current = false;
      return;
    }
    void load();
  }, [load]);

  // 有人數可算時讀所有權部（遮罩姓名與應有部分）。名單換新（name_mismatch）時 roster 設回 null，這裡重讀
  const needRoster = status === 'ready' && list?.summary.status === 'evaluated' && roster === null && !rosterFailed;
  useEffect(() => {
    if (!needRoster) return;
    let cancelled = false;
    void loadRoster(propertyId).then((value) => {
      if (cancelled) return;
      if (value) setRoster(value);
      else setRosterFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [needRoster, propertyId]);

  if (status === 'loading') {
    return (
      <section id={PANEL_ANCHOR_ID} aria-label={CASE_CO_OWNER_TEXT.title} aria-busy="true">
        <SectionHead met={view.met} />
        <div className="flex flex-col gap-2 border-t py-3 text-sm">
          <GapLine met={view.met} gap={view.gap} />
        </div>
      </section>
    );
  }
  if (status === 'hidden') return <StatusOnly view={{ mode: 'status', met: view.met, gap: view.gap }} />;
  if (status === 'failed' || list === null) {
    return (
      <section id={PANEL_ANCHOR_ID} aria-label={CASE_CO_OWNER_TEXT.title}>
        <SectionHead met={view.met} />
        <div className="flex flex-col items-start gap-2 border-t py-3 text-sm">
          <p role="alert" className="text-destructive">{PANEL_LOAD_FAILED_TEXT}</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            {RELOAD_LABEL}
          </Button>
        </div>
      </section>
    );
  }

  const evaluated = list.summary.status === 'evaluated';
  // 送簽之後同意書不可改；出面的屋主不在所有權部上時，上傳也一定被擋下
  const editable = view.draft && evaluated;
  const items = summaryItems(list.summary);
  const met = list.summary.met === true;
  const rows = roster && evaluated ? coOwnerRowsOf(roster, list.consents) : [];
  const options = roster ? coverOptions(roster) : [];
  const countedNote = notCountedNote(list.summary, list.consents);
  const consentRows = list.consents.map(consentRowView);
  const download = templateDownload(kind);

  const decideNotice = async (decision: 'agree' | 'object') => {
    // 送出的版本是畫面顯示的那份告知的版本（MIL-262）。沒有版本時不送
    const version = list.notice.version;
    if (!hasNoticeVersion(version)) return;
    setNoticeBusy(decision);
    setNoticeError(null);
    const result = await postNotice(contractId, decision, version);
    setNoticeBusy(null);
    if (!result.ok) {
      if (result.stale) {
        // 告知已更新：重讀換成新的告知，清掉答案，不自動重送
        setAnswer('none');
        await load();
      }
      setNoticeError(result.text);
      return;
    }
    setAnswer(decision);
    setList(result.list);
  };

  const focusFirst = (found: UploadErrors) => {
    const target = found.file ? ids.file : ids.covered;
    setTimeout(() => document.getElementById(target)?.focus(), 0);
  };

  // 重讀所有權部。名單有變時換掉名單、清掉勾選並提示重新勾選；沒變時勾選保留；讀不到時留著舊名單與勾選。已選的檔案與種類一律不動
  const reread = async () => {
    setRereading(true);
    const result = await reader.reread(propertyId, roster);
    const effect = rosterRereadEffect(result, [], rereadAttempts);
    // 較晚回來的舊結果不改任何東西，讀取中的狀態交給較新的那一次
    if (!effect) return;
    setRereading(false);
    if (effect.roster) setRoster(effect.roster);
    setCovered((current) => rosterRereadEffect(result, current, rereadAttempts)?.covered ?? current);
    setRosterFailed(effect.failed);
    setRosterNotice(effect.notice);
    setRereadAttempts(effect.attempts);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !roster) return;
    // 內容未完成時不送出：欄位錯誤各自關聯到欄位，焦點移到第一個有錯的欄位
    const found = uploadErrorsOf({ file: file ?? undefined, covered }, list.max_bytes);
    setErrors(found);
    setFormError(null);
    if (found.file || found.covered) {
      focusFirst(found);
      return;
    }
    const body = new FormData();
    body.set('file', file!);
    body.set('kind', kind);
    body.set('covered_rows', coveredRowsPayload(covered, roster));
    setBusy(true);
    setListError(null);
    setDone(null);
    const result = await postUpload(contractId, body, list.max_bytes);
    setBusy(false);
    if (result.ok) {
      setFile(null);
      setFileKey((n) => n + 1);
      setCovered([]);
      setErrors({});
      setDone(UPLOADED_TEXT);
      setRosterNotice(null);
      await load();
      return;
    }
    const { failure } = result;
    // 所有權部換新：重讀後名單有變才清掉已選的列（reread），檔案與種類留著。重讀期間表單不卸載（roster 留著舊的，讀到新的再換）
    if (failure.rereadRoster) {
      void reread();
    }
    if (failure.field === 'file' || failure.field === 'covered') {
      setErrors({ [failure.field]: failure.text });
      focusFirst({ [failure.field]: failure.text });
    } else setFormError(failure.text);
    if (failure.reloadList) await load();
  };

  const confirmWithdraw = async () => {
    if (!withdrawTarget || withdrawing) return;
    setWithdrawing(true);
    setWithdrawError(null);
    setListError(null);
    setDone(null);
    const result = await postWithdraw(contractId, withdrawTarget);
    setWithdrawing(false);
    if (result.ok) {
      setWithdrawTarget(null);
      setDone(WITHDRAWN_TEXT);
      await load();
      return;
    }
    // 409：那一份已經不在待核對，狀態變了。關掉視窗，原因寫在頁面上並重讀
    if (result.reload) {
      setWithdrawTarget(null);
      setListError(result.text);
      await load();
      return;
    }
    setWithdrawError(result.text);
  };

  const toggleCovered = (rowNo: number, checked: boolean) => {
    setCovered((current) => (checked ? [...current, rowNo] : current.filter((n) => n !== rowNo)));
    setErrors((current) => ({ ...current, covered: undefined }));
  };

  return (
    <section id={PANEL_ANCHOR_ID} aria-label={CASE_CO_OWNER_TEXT.title}>
      <SectionHead met={view.met} />
      <div className="flex flex-col gap-5 border-t py-3 text-sm">
        <div className="flex flex-col gap-2">
          <GapLine met={view.met} gap={view.gap} />
          {evaluated && (
            <>
              <p role="status" className="break-words text-muted-foreground">{summaryHeadline(met)}</p>
              {items && (
                <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
                  {items.map((i) => (
                    <div key={i.key} className="flex gap-2">
                      <dt className="text-muted-foreground">{i.label}</dt>
                      <dd className="tabular-nums">{i.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <ul className="list-disc pl-5 text-muted-foreground">
                {ruleLines().map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {countedNote && <p role="status" className="break-words">{countedNote}</p>}
            </>
          )}
        </div>

        {evaluated && (
          <div className="flex flex-col gap-1">
            <h3 className="font-medium">{CASE_CO_OWNER_TEXT.rowsTitle}</h3>
            {roster === null && !rosterFailed && <p className="text-muted-foreground">{ROSTER_LOADING_TEXT}</p>}
            {rereading && !rosterFailed && <p role="status" className="text-muted-foreground">{ROSTER_RELOADING_TEXT}</p>}
            {rosterNotice && <p role="status" className="break-words">{rosterNotice}</p>}
            {rosterFailed && (
              <div className="flex flex-col items-start gap-2">
                <p role="alert" className="text-destructive">{rereadAttempts > 0 ? ROSTER_RETRY_FAILED_TEXT(rereadAttempts) : ROSTER_LOAD_FAILED_TEXT}</p>
                <Button size="sm" variant="outline" disabled={rereading} onClick={() => void reread()}>
                  {rereading ? ROSTER_RELOADING_TEXT : RELOAD_LABEL}
                </Button>
              </div>
            )}
            {rows.length > 0 && (
              <ul className="border-t">
                {rows.map((r) => (
                  <li key={r.rowNo} data-row={r.rowNo} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b px-1 py-2">
                    <span className="min-w-0 flex-1 break-words">
                      {r.holder}
                      <span className="text-muted-foreground">（應有部分 {r.share}）</span>
                    </span>
                    <span className="shrink-0 text-xs">{r.label}</span>
                    {r.detail && <span className="basis-full break-words text-xs text-muted-foreground">{r.detail}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {!view.draft && <p className="break-words text-muted-foreground">{CASE_CO_OWNER_TEXT.sentNote}</p>}

        {editable && !list.notice.agreed && (
          <div className="flex flex-col gap-2">
            <h3 className="font-medium">{list.notice.title}</h3>
            <p className="text-muted-foreground">{NOTICE_INTRO}</p>
            <p className="whitespace-pre-line break-words">{list.notice.text}</p>
            {answer === 'object' && <p role="status" className="break-words">{NOTICE_OBJECTED_TEXT}</p>}
            {noticeError && <p role="alert" className="break-words text-destructive">{noticeError}</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={primary ? 'default' : 'outline'} disabled={noticeBusy !== null || !hasNoticeVersion(list.notice.version)} aria-busy={noticeBusy === 'agree'} onClick={() => void decideNotice('agree')}>
                {NOTICE_AGREE_LABEL}
              </Button>
              <Button size="sm" variant="outline" disabled={noticeBusy !== null || !hasNoticeVersion(list.notice.version)} aria-busy={noticeBusy === 'object'} onClick={() => void decideNotice('object')}>
                {NOTICE_OBJECT_LABEL}
              </Button>
            </div>
          </div>
        )}

        {editable && list.notice.agreed && (
          <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4" aria-label={UPLOAD_LABEL}>
            {answer === 'agree' && <p role="status">{NOTICE_AGREED_TEXT}</p>}
            <p className="break-words text-muted-foreground">{list.requirements}</p>
            {list.has_pending && <p role="status" className="break-words">{PENDING_BLOCK_TEXT}</p>}
            {formError && <p role="alert" className="break-words text-destructive">{formError}</p>}
            {roster !== null && (
              <>
                <fieldset className="flex flex-col gap-1.5" disabled={list.has_pending || busy}>
                  <legend id={ids.kind} className="mb-1 font-medium">{KIND_FIELD_LABEL}</legend>
                  <RadioGroup aria-labelledby={ids.kind} disabled={list.has_pending || busy} value={kind} onValueChange={(next) => setKind(next as CoOwnerConsentKind)} className="flex flex-wrap gap-4">
                    {KIND_OPTIONS.map((option) => (
                      <div key={option.value} className="flex min-h-6 items-center gap-2">
                        <RadioGroupItem id={`${ids.kind}-${option.value}`} value={option.value} />
                        <Label htmlFor={`${ids.kind}-${option.value}`}>{option.label}</Label>
                      </div>
                    ))}
                  </RadioGroup>
                  <p className="break-words text-xs text-muted-foreground">
                    {kindHint(kind)}
                    {download && (
                      <>
                        {' '}
                        <a href={download.href} download className="underline underline-offset-2">
                          {download.label}
                        </a>
                      </>
                    )}
                  </p>
                </fieldset>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={ids.file}>{FILE_FIELD_LABEL}</Label>
                  <Input
                    key={fileKey}
                    id={ids.file}
                    name="file"
                    type="file"
                    accept={CONSENT_FILE_ACCEPT}
                    disabled={list.has_pending || busy}
                    aria-required="true"
                    {...errorProps(Boolean(errors.file), ids.fileError)}
                    onChange={(e) => {
                      setFile(e.target.files?.[0] ?? null);
                      setErrors((current) => ({ ...current, file: undefined }));
                    }}
                  />
                  <p className="text-xs text-muted-foreground">{fileRuleText(list.max_bytes)}</p>
                  {errors.file && <p id={ids.fileError} role="alert" className="break-words text-destructive">{errors.file}</p>}
                </div>

                <fieldset id={ids.covered} tabIndex={-1} className="flex flex-col gap-1.5" disabled={list.has_pending || busy} {...errorProps(Boolean(errors.covered), ids.coveredError)}>
                  <legend className="mb-1 font-medium">{COVERED_FIELD_LABEL}</legend>
                  <div className="flex flex-col gap-1">
                    {options.map((option) => (
                      <div key={option.value} className="flex min-h-6 items-start gap-2">
                        <Checkbox id={`${ids.covered}-${option.value}`} checked={covered.includes(option.value)} onCheckedChange={(next) => toggleCovered(option.value, next === true)} />
                        <Label htmlFor={`${ids.covered}-${option.value}`} className="leading-snug">
                          {option.label}
                        </Label>
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">{options.length > 0 ? COVERED_FIELD_EXTRA : NO_COVER_OPTIONS_TEXT}</p>
                  {errors.covered && <p id={ids.coveredError} role="alert" className="break-words text-destructive">{errors.covered}</p>}
                </fieldset>

                <div>
                  <Button type="submit" size="sm" variant={primary ? 'default' : 'outline'} disabled={list.has_pending || busy} aria-busy={busy}>
                    {busy ? CASE_CO_OWNER_TEXT.uploading : UPLOAD_LABEL}
                  </Button>
                </div>
              </>
            )}
          </form>
        )}

        <div className="flex flex-col gap-2">
          <h3 className="font-medium">{CASE_CO_OWNER_TEXT.consentsTitle}</h3>
          {done && <p role="status">{done}</p>}
          {listError && <p role="alert" className="break-words text-destructive">{listError}</p>}
          {consentRows.length === 0 ? (
            <p className="text-muted-foreground">{EMPTY_LIST_TEXT}</p>
          ) : (
            <ul className="border-t">
              {consentRows.map((r: ConsentRowView) => (
                <li key={r.id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b px-1 py-2">
                  <span className="min-w-0 flex-1 break-words">
                    {r.kindLabel}（第 {r.seq} 份）
                    <span className="text-muted-foreground">，{formatTaipeiDateTime(r.uploadedAt)}，{r.coveredText}</span>
                  </span>
                  <Badge variant="outline">{statusPresentation('coOwnerConsent', r.status).label}</Badge>
                  {r.canWithdraw && editable && (
                    <Button size="sm" variant="outline" className={DANGER_TRIGGER} onClick={() => setWithdrawTarget(r.id)}>
                      {WITHDRAW_LABEL}
                    </Button>
                  )}
                  {r.detail && <span className="basis-full break-words text-xs text-muted-foreground">{r.detail}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <AlertDialog
        open={withdrawTarget !== null}
        onOpenChange={(next) => {
          // 送出中不關閉，避免使用者以為取消了、請求卻已送出
          if (withdrawing) return;
          if (!next) {
            setWithdrawTarget(null);
            setWithdrawError(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{WITHDRAW_TITLE}</AlertDialogTitle>
            <AlertDialogDescription>{WITHDRAW_BODY}</AlertDialogDescription>
          </AlertDialogHeader>
          {withdrawError && <p role="alert" className="break-words text-sm text-destructive">{withdrawError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={withdrawing}>{CASE_CO_OWNER_TEXT.cancel}</AlertDialogCancel>
            <Button variant="destructive" className="bg-destructive text-white hover:bg-destructive/90" disabled={withdrawing} aria-busy={withdrawing} onClick={() => void confirmWithdraw()}>
              {withdrawing ? CASE_CO_OWNER_TEXT.withdrawing : WITHDRAW_LABEL}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
