'use client';

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { useState } from 'react';
import { App as AntApp, Button, Card, Checkbox, ConfigProvider, Flex, Form, Radio, theme } from 'antd';
import type { FormInstance } from 'antd';
import { useRouter } from 'next/navigation';
import ContractNotice, { type NoticeItem } from '@/components/ContractNotice';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';
import layout from '@/components/page/FormPageLayout.module.css';
import TranscriptFields, { transcriptFormData, type TranscriptFormValues } from '@/components/ownership/TranscriptFields';
import { buildAnchorPayload, type AnchorFormValues } from '@/lib/properties/anchor-form';
import { kindOptions, requestLinkUrl } from '@/lib/mandate-requests/view';
import type { MandateRequestCreated, MandateRequestKind, PropertyType } from '@/lib/types';
import DraftFields from './DraftFields';
import RequestLinkPanel from './RequestLinkPanel';

// 業者產生申請連結（MIL-206 畫面段，驗收 1、2、3）。一頁完成：選種類、選填代填物件資料與代傳謄本、產生連結。
// 產生後同一頁顯示連結、QR code 與複製按鈕。連結只在這一次回應出現，離開這一頁後沒有地方能再看到。
// 沒複製時，到申請詳情頁重新產生連結（GitHub #253，PracticeRequestDetail）。
// 平台不寄信給屋主：沒有「寄給屋主」的功能，業者自己把連結或 QR code 交給屋主。
// 只列已驗證業別對應的種類。業別都沒驗證時不顯示表單，說明要先完成業別的核對。
// 頁面類型是表單（#274，規格 #271）：PageHeader 加一張卡片，卡片內用 h2 小標題分三組，送出鈕在卡片底部靠左。
// 常駐說明改成欄位提示（Form.Item 的 extra）與頁首下的一個提示框（ContractNotice，同合約詳情的合併做法）。
// 連結產生後的結果畫面也只有一個提示框，primary 只有 RequestLinkPanel 的「複製連結」。

export interface FormValues {
  kind: MandateRequestKind;
  withDraft?: boolean;
  withTranscript?: boolean;
  name?: string;
  address?: string;
  type?: PropertyType;
  size?: number | null;
  default_rent?: number | null;
  note?: string;
  anchor?: AnchorFormValues;
  transcript?: TranscriptFormValues;
}

interface ApiError {
  error?: string;
  code?: string;
}

export interface Generated {
  created: MandateRequestCreated;
  url: string;
  /** 謄本沒有送出時的原因。連結已經產生，所以只提醒，不當成失敗。 */
  transcriptError: string | null;
}

/** 代傳謄本的個資限制。勾選代傳謄本時，在頁首下的提示框出現。 */
const TRANSCRIPT_NOTICE = '業者代傳謄本不代表屋主同意個資告知。屋主確認代填資料並同意後，平台才把謄本轉成屋主的謄本送核對。';
/** 代填物件資料的提示。放在「替屋主代填物件資料」勾選項底下。 */
const DRAFT_HINT = '屋主確認前，這些資料不算登錄，不佔建號，別人查不到。7 天後連同連結一起失效。';
const LINK_EXPIRY_HINT = '連結 7 天後失效。';
const NO_MAIL_NOTICE = '平台不寄信給屋主。請自己把連結或 QR code 交給屋主。';

/** 連結產生後的提示框內容：離開頁面的限制、謄本沒有送出的警告（有才列）、平台不寄信。 */
export function generatedNoticeItems(transcriptError: string | null): NoticeItem[] {
  const items: NoticeItem[] = [
    {
      key: 'leave',
      type: 'warning',
      title: '離開這一頁後不能再顯示連結',
      body: '平台沒有保存連結本身。請現在複製連結，或讓屋主掃描 QR code。沒複製時，到這份申請的詳情頁按「重新產生連結」。',
    },
  ];
  if (transcriptError) {
    items.push({
      key: 'transcript',
      type: 'warning',
      title: '代填的物件資料已存下，謄本沒有送出',
      body: `${transcriptError}。需要代傳謄本時，請重新產生連結。`,
    });
  }
  items.push({ key: 'no-mail', type: 'info', title: NO_MAIL_NOTICE, body: null });
  return items;
}

/** 送出前的提示框內容：勾選代傳謄本時列個資限制，送出失敗時列失敗訊息。 */
export function formNoticeItems({ withTranscript, error }: { withTranscript: boolean; error: string | null }): NoticeItem[] {
  const items: NoticeItem[] = [];
  if (error) items.push({ key: 'error', type: 'error', title: '產生連結失敗', body: error });
  if (withTranscript) items.push({ key: 'transcript-privacy', type: 'warning', title: TRANSCRIPT_NOTICE, body: null });
  return items;
}

export function GeneratedLinkView({ generated, onAgain }: { generated: Generated; onAgain: () => void }) {
  const router = useRouter();
  const { created, url } = generated;

  return (
    <Flex vertical gap="large">
      <PageHeader title={`已產生${created.kind_label}連結`} back={{ href: '/requests', label: backTo(NAV_LABEL.requests) }} />
      <ContractNotice items={generatedNoticeItems(generated.transcriptError)} />
      <Card size="small">
        <RequestLinkPanel url={url} kindLabel={created.kind_label} deadline={created.deadline} hasDraft={Boolean(created.draft)} />
      </Card>
      <Flex gap="small" wrap>
        <Button onClick={onAgain}>再產生一個</Button>
        <Button onClick={() => router.push(`/requests/${created.id}`)}>查看這份申請</Button>
      </Flex>
    </Flex>
  );
}

// 不自己包 AntApp：訊息放在後台殼層的 App（AppShell），同登錄物件頁。
export default function RequestNewPage({ creatableKinds }: { creatableKinds: MandateRequestKind[] }) {
  return <RequestNewPageBody creatableKinds={creatableKinds} />;
}

function RequestNewPageBody({ creatableKinds }: { creatableKinds: MandateRequestKind[] }) {
  const router = useRouter();
  const [generated, setGenerated] = useState<Generated | null>(null);

  if (creatableKinds.length === 0) {
    return (
      <Flex vertical gap="large">
        <PageHeader title="產生申請連結" back={{ href: '/requests', label: backTo(NAV_LABEL.requests) }} />
        <EmptyState
          description="貴公司還沒有通過驗證的代管業或包租業，不能產生申請連結。請先完成業別的核對。"
          action={
            <Button type="primary" onClick={() => router.push('/practice')}>
              前往執業主體
            </Button>
          }
        />
      </Flex>
    );
  }

  // 表單與結果各自是一個元件：按「再產生一個」時表單重新掛載，欄位回到初始值
  return generated ? (
    <GeneratedLinkView generated={generated} onAgain={() => setGenerated(null)} />
  ) : (
    <GenerateForm creatableKinds={creatableKinds} onGenerated={setGenerated} />
  );
}

function GenerateForm({ creatableKinds, onGenerated }: { creatableKinds: MandateRequestKind[]; onGenerated: (generated: Generated) => void }) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const withDraft = Form.useWatch('withDraft', form);
  const withTranscript = Form.useWatch('withTranscript', form);

  const submit = async (values: FormValues) => {
    setSubmitting(true);
    setError(null);
    try {
      const draft = values.withDraft
        ? {
            name: (values.name ?? '').trim(),
            address: (values.address ?? '').trim(),
            type: values.type,
            size: values.size ?? null,
            default_rent: values.default_rent ?? null,
            note: values.note ?? '',
            equipment: [],
            anchor: buildAnchorPayload(values.anchor),
          }
        : null;
      const res = await fetch('/api/mandate-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: values.kind, draft }),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: MandateRequestCreated } & ApiError;
      if (!res.ok || !json.data) {
        setError(`${json.error ?? '產生連結失敗'}。請檢查欄位後再按一次。`);
        return;
      }
      const created = json.data;

      let transcriptError: string | null = null;
      if (draft && values.withTranscript && values.transcript) {
        const body = transcriptFormData(values.transcript);
        if (!body) {
          transcriptError = '沒有選擇謄本檔案';
        } else {
          const up = await fetch(`/api/mandate-requests/${encodeURIComponent(created.id)}/transcript`, { method: 'POST', body });
          if (!up.ok) {
            const upJson = (await up.json().catch(() => ({}))) as ApiError;
            transcriptError = upJson.error ?? '謄本上傳失敗';
          }
        }
      }
      onGenerated({ created, url: requestLinkUrl(window.location.origin, created.link_path), transcriptError });
    } catch {
      setError('網路發生問題。請檢查連線後再按一次。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <RequestFormView
      form={form}
      creatableKinds={creatableKinds}
      withDraft={Boolean(withDraft)}
      withTranscript={Boolean(withTranscript)}
      error={error}
      submitting={submitting}
      onFinish={(values) => void submit(values)}
      onFinishFailed={() => {
        void message.error('欄位有誤，請修正後再按一次');
      }}
    />
  );
}

export interface RequestFormViewProps {
  form: FormInstance<FormValues>;
  creatableKinds: MandateRequestKind[];
  /** 勾選「替屋主代填物件資料」。決定要不要展開代填欄位與「代傳謄本」小標題。 */
  withDraft: boolean;
  /** 勾選「代傳這個物件的謄本」。只在 withDraft 時有意義。 */
  withTranscript: boolean;
  error: string | null;
  submitting: boolean;
  onFinish: (values: FormValues) => void;
  onFinishFailed: () => void;
}

/** 表單的畫面部分：只由屬性決定輸出，勾選與失敗狀態不在這裡，所以測試能渲染五種狀態。 */
export function RequestFormView({ form, creatableKinds, withDraft, withTranscript, error, submitting, onFinish, onFinishFailed }: RequestFormViewProps) {
  const { token } = theme.useToken();
  const showTranscript = withDraft && withTranscript;

  return (
    <Flex vertical gap="large">
      <PageHeader title="產生申請連結" back={{ href: '/requests', label: backTo(NAV_LABEL.requests) }} />
      <ContractNotice items={formNoticeItems({ withTranscript: showTranscript, error })} />
      <Card size="small">
        {/* 欄位之間留出錯誤訊息的位置，同登錄物件頁 */}
        <ConfigProvider theme={{ components: { Form: { itemMarginBottom: token.marginLG + token.marginXS } } }}>
          <Form<FormValues>
            form={form}
            layout="vertical"
            requiredMark={false}
            disabled={submitting}
            initialValues={{ kind: creatableKinds[0], type: '整層住家', withDraft: false, withTranscript: false }}
            onFinish={onFinish}
            onFinishFailed={onFinishFailed}
          >
            {/* 卡片維持全寬，欄位區限制寬度並靠左（同登錄物件頁） */}
            <Flex vertical gap="large" className={layout.fields}>
              <Flex vertical gap="middle">
                <h2 className={`type-section-title ${layout.groupTitle}`}>申請的種類</h2>
                <Form.Item name="kind" extra={LINK_EXPIRY_HINT}>
                  <Radio.Group options={kindOptions(creatableKinds)} />
                </Form.Item>
              </Flex>

              <Flex vertical gap="middle">
                <h2 className={`type-section-title ${layout.groupTitle}`}>代填物件資料（選填）</h2>
                <Form.Item name="withDraft" valuePropName="checked" extra={DRAFT_HINT}>
                  <Checkbox>替屋主代填物件資料</Checkbox>
                </Form.Item>
                {withDraft && <DraftFields form={form} />}
              </Flex>

              {withDraft && (
                <Flex vertical gap="middle">
                  <h2 className={`type-section-title ${layout.groupTitle}`}>代傳謄本（選填）</h2>
                  <Form.Item name="withTranscript" valuePropName="checked">
                    <Checkbox>代傳這個物件的謄本</Checkbox>
                  </Form.Item>
                  {withTranscript && <TranscriptFields form={form} prefix={['transcript']} />}
                </Flex>
              )}

              <Flex gap="small">
                <Button type="primary" htmlType="submit" loading={submitting}>
                  產生申請連結
                </Button>
                <Button href="/requests">取消</Button>
              </Flex>
            </Flex>
          </Form>
        </ConfigProvider>
      </Card>
    </Flex>
  );
}
