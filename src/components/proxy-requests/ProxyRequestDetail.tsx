'use client';

import { useState } from 'react';
import { App as AntApp, Button, Descriptions, Typography } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import DetailPage from '@/components/page/DetailPage';
import NextStep from '@/components/page/NextStep';
import SettingsSection from '@/components/page/SettingsSection';
import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import { requestLinkUrl } from '@/lib/mandate-requests/view';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { issueProxyContactLinkCall, reissueProxyLinkCall, revokeProxyLinkCall } from './proxy-request-api';
import ProxyLinkDialog, { type ProxyLinkDialogKind } from './ProxyLinkDialog';
import ProxyLinkReveal from './ProxyLinkReveal';
import ProxyStageTag from './ProxyStageTag';
import ProxyTranscriptForm from './ProxyTranscriptForm';
import { PROXY_NEW_HREF, proxyActions, proxyDetailHref, proxyNextStep, proxyDisplay, type ProxyRequestView } from '@/lib/proxy-requests/proxy-request-view';

/** 視窗種類對應的 API 呼叫。重發與補填回新連結，作廢回作廢結果。 */
const DIALOG_CALLS: Record<ProxyLinkDialogKind, (id: string) => ReturnType<typeof reissueProxyLinkCall> | ReturnType<typeof revokeProxyLinkCall>> = {
  reissue: reissueProxyLinkCall,
  contact: issueProxyContactLinkCall,
  revoke: revokeProxyLinkCall,
};

const OWNER_CONTACT_TEXT = { filled: T.ownerContactFilled, missing: T.ownerContactMissing, closed: T.ownerContactClosed } as const;

// 代辦申請的進度頁（MIL-258 畫面段甲，ADR-0033）。業者讀自己的代辦申請：階段、下一步、能做的動作。
// 階段只有四個值。畫面不顯示屋主有沒有開過連結，不顯示核對未通過的原因。
// 能做的動作由 proxy-request-view.ts 的 proxyActions 決定：
// - 待屋主確認：還沒代傳謄本時傳謄本。有謄本時重發與作廢連結（都要確認）。
// - 核對未通過與已失效：重新建立代辦申請。這是骨幹的出口，不做「替代辦帳號補件」。
// - 已送出：到一般申請的詳情頁接受或不接受，與建立案件。
// 重發後的新連結放在記憶體，只顯示這一次。離開頁面或重新整理後看不到。

// antd 的 message 要在 App 底下才能用，各元件自己包一層（同 RequestNewPage）
export default function ProxyRequestDetail(props: { request: ProxyRequestView }) {
  return (
    <AntApp>
      <ProxyRequestDetailBody {...props} />
    </AntApp>
  );
}

function ProxyRequestDetailBody({ request }: { request: ProxyRequestView }) {
  const router = useRouter();
  const { message } = AntApp.useApp();
  const [dialog, setDialog] = useState<ProxyLinkDialogKind | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [issued, setIssued] = useState<{ url: string; expiresAt: string; variant: 'confirm' | 'contact' } | null>(null);

  const actions = proxyActions(request);
  const next = proxyNextStep(request);
  const display = proxyDisplay(request);

  const closeDialog = () => {
    if (pending) return;
    setDialog(null);
    setDialogError(null);
  };

  const submitDialog = async () => {
    if (!dialog) return;
    setPending(true);
    setDialogError(null);
    const result = await DIALOG_CALLS[dialog](request.id);
    setPending(false);
    if (!result.ok) {
      setDialogError(result.message);
      // 狀態可能已變（例如屋主剛確認）。重讀進度，畫面才不會留著不能做的按鈕
      if (result.code === 'not_open') router.refresh();
      return;
    }
    if ('link_path' in result.data) {
      setIssued({ url: requestLinkUrl(window.location.origin, result.data.link_path), expiresAt: result.data.link_expires_at, variant: dialog === 'contact' ? 'contact' : 'confirm' });
    } else {
      // 作廢後，剛才顯示的連結也已失效
      setIssued(null);
      void message.success(T.revoked);
    }
    setDialog(null);
    router.refresh();
  };

  const nextActions = (
    <>
      {actions.reissue && (
        <Button type="primary" onClick={() => setDialog('reissue')}>
          {T.reissueButton}
        </Button>
      )}
      {actions.contact && (
        <Button type="primary" onClick={() => setDialog('contact')}>
          {T.contactButton}
        </Button>
      )}
      {actions.revoke && (
        <Button danger onClick={() => setDialog('revoke')}>
          {T.revokeButton}
        </Button>
      )}
      {actions.recreate && (
        <Link href={PROXY_NEW_HREF}>
          <Button type="primary">{T.recreateButton}</Button>
        </Link>
      )}
      {actions.openRequest && (
        <Link href={proxyDetailHref(request)}>
          <Button type="primary">{T.openRequestButton}</Button>
        </Link>
      )}
    </>
  );

  const showLinkNote = actions.reissue || actions.revoke;

  return (
    <>
      <DetailPage
        header={{
          title: T.detailTitleOf(request.owner_name),
          tag: <ProxyStageTag request={request} />,
          back: { href: '/requests', label: T.backToList },
        }}
        notices={issued ? <ProxyLinkReveal url={issued.url} ownerName={request.owner_name} expiresAt={issued.expiresAt} variant={issued.variant} /> : undefined}
        nextStep={
          <NextStep headline={next.headline} owner={next.owner} detail={next.detail} tone={next.tone} actions={nextActions}>
            {showLinkNote && <Typography.Text type="secondary">{T.linkActionsDescription}</Typography.Text>}
            {actions.contact && <Typography.Text type="secondary">{T.contactSectionDescription}</Typography.Text>}
          </NextStep>
        }
        aside={null}
      >
        {actions.upload && (
          <SettingsSection title={T.transcriptSectionTitleDetail}>
            <ProxyTranscriptForm
              requestId={request.id}
              onUploaded={() => {
                void message.success(T.transcriptUploaded);
                router.refresh();
              }}
            />
          </SettingsSection>
        )}
        <SettingsSection title={T.infoSectionTitle}>
          <Descriptions
            size="small"
            column={1}
            items={[
              { key: 'kind', label: T.infoKind, children: request.kind_label },
              { key: 'owner', label: T.infoOwner, children: request.owner_name },
              { key: 'created', label: T.infoCreated, children: formatTaipeiDateTime(request.created_at) },
              ...(display === 'awaiting_owner' && request.has_transcript && !request.link_revoked
                ? [{ key: 'until', label: T.infoLinkUntil, children: formatTaipeiDateTime(request.link_expires_at) }]
                : []),
              ...(display === 'awaiting_owner' && request.link_revoked
                ? [{ key: 'revoked', label: T.linkActionsTitle, children: T.linkRevokedNote }]
                : []),
              ...(request.owner_contact === 'filled' || request.owner_contact === 'missing' || request.owner_contact === 'closed'
                ? [{ key: 'ownerContact', label: T.infoOwnerContact, children: OWNER_CONTACT_TEXT[request.owner_contact] }]
                : []),
              ...(display === 'awaiting_owner'
                ? [{ key: 'transcript', label: T.infoTranscript, children: request.has_transcript ? T.transcriptDone : T.transcriptNone }]
                : []),
            ]}
          />
        </SettingsSection>
      </DetailPage>
      <ProxyLinkDialog kind={dialog} error={dialogError} pending={pending} onCancel={closeDialog} onSubmit={() => void submitDialog()} />
    </>
  );
}
