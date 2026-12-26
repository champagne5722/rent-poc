'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import BusyIcon from '@/components/auth/BusyIcon';
import LogoutAction from '@/components/auth/LogoutAction';
import { OfficialFrame, OfficialInvalidScreen, OfficialRows, OfficialTitle, TOUCH_TARGET, WRAP } from '@/components/public-confirm/OfficialScreens';
import { Button } from '@/components/reui/official/ui/button';
import { Card, CardContent, CardHeader } from '@/components/reui/official/ui/card';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';
import { Skeleton } from '@/components/reui/official/ui/skeleton';
import { requestTitle } from '@/lib/mandate-requests/owner-flow-texts';
import { claimLink, type ClaimState } from '@/lib/mandate-requests/owner-flow-client';
import { LINK_INVALID_MESSAGE, NOT_OWNER_ORG_MESSAGE } from '@/lib/mandate-requests/messages';
import type { LinkPageLoad } from '@/lib/mandate-requests/page-load';
import { licenseKindTitles } from '@/lib/mandate-requests/view';
import type { MandateRequestLinkView } from '@/lib/types';
import { Notice } from './bits';
import { LINK_TEXT, PRACTICE_LABELS } from './texts';
import OwnerRequestScreen from './OwnerRequestScreen';

// 屋主的申請連結頁（MIL-206 畫面段，官方元件的版本，#1538）。網址是 /request/<碼>，登入前就能開，所以：
// - 不套用登入後的側欄與頁首（isAuthScreen 判斷，AppShell 直接回 children）。
// - 登入前只顯示業者的名稱、統編、已驗證的業別與申請的種類。不顯示任何物件、地址、代填的內容。
// - 所有無效的連結（不存在、過期、已送出、已收回、已被別人綁定）顯示同一個畫面，不依原因改字。
// 登入沿用 email 驗證碼流程，登入後回到這一頁並自動綁定。帳號還沒有組織時，先建立屋主帳號（只填名稱），與綁定一起完成。
// 綁定後，這一頁就是屋主的確認頁（OwnerRequestScreen）。手機掃 QR code 進來：單欄，按鈕至少 44 px 高。

/** 所有無效連結共用的畫面。不得依原因改字或改版面。 */
function InvalidLink() {
  return <OfficialInvalidScreen message={LINK_INVALID_MESSAGE} />;
}

function PracticeRows({ view }: { view: MandateRequestLinkView }) {
  return (
    <OfficialRows
      rows={[
        { key: 'name', label: PRACTICE_LABELS.name, value: view.practice.name },
        { key: 'tax', label: PRACTICE_LABELS.taxId, value: view.practice.tax_id },
        { key: 'kinds', label: PRACTICE_LABELS.kinds, value: licenseKindTitles(view.practice.verified_kinds).join('、') || '—' },
        { key: 'kind', label: PRACTICE_LABELS.kind, value: view.kind_label },
      ]}
    />
  );
}

function LinkTitle({ view }: { view: MandateRequestLinkView }) {
  return <OfficialTitle>{requestTitle(view.practice.name, view.kind_label)}</OfficialTitle>;
}

const NAME_ID = 'owner-name';
const NAME_HINT_ID = 'owner-name-hint';
const NAME_ERROR_ID = 'owner-name-error';
const CLAIM_ERROR_ID = 'owner-claim-error';

/** 登入後的屋主：連結有效時自動綁定，綁定後顯示確認頁。 */
function OwnerClaim({ code, view, needsName }: { code: string; view: MandateRequestLinkView; needsName: boolean }) {
  const [state, setState] = useState<ClaimState>({ phase: needsName ? 'idle' : 'claiming' });
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (needsName) return;
    let cancelled = false;
    void claimLink(code, null).then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [code, needsName]);

  // 綁定失敗後，焦點回到送出鈕：送出中按鈕停用，焦點會掉到頁面最上面
  useEffect(() => {
    if (state.phase === 'error' && needsName) submitRef.current?.focus();
  }, [state.phase, needsName]);

  if (state.phase === 'invalid') return <InvalidLink />;
  if (state.phase === 'done') return <OwnerRequestScreen request={state.request} onChange={(next) => setState({ phase: 'done', request: next })} />;

  const claiming = state.phase === 'claiming';
  if (!needsName && claiming) {
    // 綁定中：標題與業者資料照舊，下面是讀取中的骨架（progressbar，不是 live region）
    return (
      <OfficialFrame>
        <Card>
          <CardHeader>
            <LinkTitle view={view} />
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            <PracticeRows view={view} />
            <div role="progressbar" aria-busy="true" aria-label={LINK_TEXT.opening} className="flex flex-col gap-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-11 w-full" />
            </div>
          </CardContent>
        </Card>
      </OfficialFrame>
    );
  }

  return (
    <OfficialFrame>
      <Card>
        <CardHeader>
          <LinkTitle view={view} />
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <PracticeRows view={view} />
          <div id={CLAIM_ERROR_ID}>
            {state.phase === 'error' && (
              <Notice kind="error" live title={state.message}>
                {state.code === 'identity_not_chosen' ? (
                  <Button asChild variant="outline" size="lg" className={`${TOUCH_TARGET} mt-2 w-full sm:w-auto`}>
                    <Link href="/login">{LINK_TEXT.chooseIdentity}</Link>
                  </Button>
                ) : undefined}
              </Notice>
            )}
          </div>
          {needsName && (
            <div className="flex flex-col gap-4">
              <p className={WRAP}>{LINK_TEXT.needsNameIntro}</p>
              {/* 原生表單與送出鈕（F14）：Enter 也能送出。離開欄位與送出時都檢查；送出時沒填，焦點回到欄位 */}
              <form
                noValidate
                className="flex flex-col gap-4"
                aria-busy={claiming || undefined}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (claiming) return;
                  if (name.trim() === '') {
                    setNameError(LINK_TEXT.ownerNameRequired);
                    nameRef.current?.focus();
                    return;
                  }
                  setNameError(null);
                  setState({ phase: 'claiming' });
                  void claimLink(code, name.trim()).then(setState);
                }}
              >
                <Field data-invalid={nameError ? true : undefined}>
                  <FieldLabel htmlFor={NAME_ID}>{LINK_TEXT.ownerNameLabel}</FieldLabel>
                  <Input
                    ref={nameRef}
                    id={NAME_ID}
                    name="ownerName"
                    type="text"
                    autoComplete="name"
                    className={TOUCH_TARGET}
                    value={name}
                    disabled={claiming}
                    aria-required
                    aria-invalid={nameError ? true : undefined}
                    aria-describedby={[nameError ? NAME_ERROR_ID : null, NAME_HINT_ID].filter(Boolean).join(' ')}
                    onChange={(event) => {
                      setName(event.target.value);
                      if (nameError) setNameError(null);
                    }}
                    onBlur={() => setNameError(name.trim() === '' ? LINK_TEXT.ownerNameRequired : null)}
                  />
                  <FieldDescription id={NAME_HINT_ID} className={WRAP}>
                    {LINK_TEXT.ownerNameHint}
                  </FieldDescription>
                  {nameError && (
                    <FieldError id={NAME_ERROR_ID} className={WRAP}>
                      {nameError}
                    </FieldError>
                  )}
                </Field>
                <Button ref={submitRef} type="submit" size="lg" className={`${TOUCH_TARGET} w-full`} disabled={claiming} aria-busy={claiming || undefined} aria-describedby={state.phase === 'error' ? CLAIM_ERROR_ID : undefined}>
                  {claiming && <BusyIcon />}
                  {LINK_TEXT.createAccount}
                </Button>
              </form>
            </div>
          )}
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}

export default function OwnerLinkPage({ code, load }: { code: string; load: LinkPageLoad }) {
  if (load.kind === 'invalid') return <InvalidLink />;
  const { view } = load;

  if (load.kind === 'owner') return <OwnerClaim code={code} view={view} needsName={false} />;
  if (load.kind === 'no_identity') return <OwnerClaim code={code} view={view} needsName />;

  return (
    <OfficialFrame>
      <Card>
        <CardHeader>
          <LinkTitle view={view} />
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <PracticeRows view={view} />
          {load.kind === 'not_owner' ? (
            <div className="flex flex-col gap-4">
              <Notice kind="warning" title={NOT_OWNER_ORG_MESSAGE} />
              <div>
                <LogoutAction label={LINK_TEXT.logoutOther} className={`${TOUCH_TARGET} w-full sm:w-auto`} />
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <p className={WRAP}>{LINK_TEXT.loginIntro}</p>
              <Button asChild size="lg" className={`${TOUCH_TARGET} w-full`}>
                <Link href={`/login?next=${encodeURIComponent(`/request/${code}`)}`}>{LINK_TEXT.loginButton}</Link>
              </Button>
              <p className={`${WRAP} text-sm text-muted-foreground`}>{LINK_TEXT.loginHint}</p>
            </div>
          )}
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}
