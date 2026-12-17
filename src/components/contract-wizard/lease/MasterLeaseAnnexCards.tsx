'use client';

// 包租契約書範本 v4 的附件一與附件三（#855，ADR-0112 決議 5）。內容隨草稿存進合約欄位。
// 附件一照官方的 12 項逐項填：勾選與填寫處排在官方文字裡，選項與文字只有 definition.ts 一份。
// 附件二由契約帶出，不在這裡填。

import { Button, DatePicker, Flex, Form, Input, Radio, Checkbox, Select, Table, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { CONDITION_ANNEX_ITEMS, CONDITION_ANNEX_TITLE, conditionAnnexIssues, type ConditionAnnex } from '@/lib/master-lease-annex';
import { annexTokens } from '@/lib/master-lease-annex/form-tokens';
import { REPAIR_ANNEX_ITEMS, REPAIR_ANNEX_TITLE, repairAnnexIssues, type RepairAnnex, type RepairEntry } from '@/lib/master-lease-annex/repair';
import styles from '../steps.module.css';

function Remaining({ issues }: { issues: readonly string[] }) {
  return <Typography.Text type="secondary">{issues.length === 0 ? '都已填完。' : `還有 ${issues.length} 個項目要處理：${issues[0]}。`}</Typography.Text>;
}

export function ConditionAnnexCard({ annex, onChange }: { annex: ConditionAnnex; onChange: (next: ConditionAnnex) => void }) {
  const choose = (key: string, value: string | null) => {
    const choices = { ...annex.choices };
    if (value === null) delete choices[key];
    else choices[key] = value;
    onChange({ ...annex, choices });
  };
  return (
    <section aria-label={`附件一　${CONDITION_ANNEX_TITLE}`}>
      <h3 className="type-section-title">附件一　{CONDITION_ANNEX_TITLE}</h3>
      <Flex vertical gap="middle">
        <Form layout="vertical" size="small" component="div">
          <Form.Item label="填表日期" required className={styles.flush}>
            <DatePicker
              aria-label="現況確認書的填表日期"
              value={annex.filledOn ? dayjs(annex.filledOn) : null}
              onChange={(date) => onChange({ ...annex, filledOn: date ? date.format('YYYY-MM-DD') : '' })}
            />
          </Form.Item>
        </Form>
        {CONDITION_ANNEX_ITEMS.map(({ no, content, remark }) => (
          <section key={no} aria-label={`現況確認書第 ${no} 項`}>
            <Typography.Text strong>第 {no} 項</Typography.Text>
            <div className={styles.annexItem}>
              {annexTokens(content).map((token, index) => {
                if (token.type === 'break') return <br key={index} />;
                if (token.type === 'text') return <span key={index}>{token.text}</span>;
                if (token.type === 'input') {
                  return (
                    <Input
                      key={index}
                      size="small"
                      className={styles.annexInput}
                      aria-label={`第 ${no} 項 ${token.label}`}
                      maxLength={200}
                      value={annex.values[token.key] ?? ''}
                      onChange={(e) => onChange({ ...annex, values: { ...annex.values, [token.key]: e.target.value } })}
                    />
                  );
                }
                const checked = annex.choices[token.key] === token.value;
                return token.single ? (
                  <Radio key={index} name={`annex-${token.key}`} checked={checked} onChange={() => choose(token.key, token.value)}>
                    {token.label}
                  </Radio>
                ) : (
                  <Checkbox key={index} aria-label={token.label === '' ? `第 ${no} 項 下面這一格` : undefined} checked={checked} onChange={(e) => choose(token.key, e.target.checked ? 'on' : null)}>
                    {token.label}
                  </Checkbox>
                );
              })}
            </div>
            {remark && <Typography.Paragraph type="secondary" className={`type-caption ${styles.note}`}>{remark}</Typography.Paragraph>}
          </section>
        ))}
        <Remaining issues={conditionAnnexIssues(annex)} />
      </Flex>
    </section>
  );
}

const HANDOVER = [{ value: 'as_is', label: '現狀' }, { value: 'after_repair', label: '修繕後點交' }];
const PAYER = [{ value: 'operator', label: '包租業' }, { value: 'lessor', label: '出租人' }, { value: 'other', label: '其他' }];

interface RepairRow {
  key: string;
  area: string;
  item: string;
  /** 自己加的列在 extras 的位置。官方列出的設備是 null。 */
  extra: number | null;
  entry: RepairEntry;
}

export function RepairAnnexCard({ annex, onChange }: { annex: RepairAnnex; onChange: (next: RepairAnnex) => void }) {
  const rows: RepairRow[] = [
    ...REPAIR_ANNEX_ITEMS.flatMap(([area, items]) => items.map((item): RepairRow => ({ key: `${area}:${item}`, area, item, extra: null, entry: annex.entries[`${area}:${item}`] ?? {} }))),
    ...annex.extras.map((entry, index): RepairRow => ({ key: `extra:${index}`, area: '其他', item: entry.item, extra: index, entry })),
  ];
  const patch = (row: RepairRow, values: Partial<RepairEntry & { item: string }>) =>
    row.extra === null
      ? onChange({ ...annex, entries: { ...annex.entries, [row.key]: { ...row.entry, ...values } } })
      : onChange({ ...annex, extras: annex.extras.map((entry, index) => (index === row.extra ? { ...entry, ...values } : entry)) });
  const name = (row: RepairRow) => (row.item ? `${row.area} ${row.item}` : `其他第 ${(row.extra ?? 0) + 1} 列`);

  const payer = (title: string, key: 'damage' | 'cost', otherKey: 'damageOther' | 'costOther') => ({
    title,
    width: 130,
    render: (_: unknown, row: RepairRow) => (
      <Flex vertical gap="small">
        <Select size="small" allowClear placeholder="請選擇" className={styles.full} aria-label={`${name(row)}的${title}`} options={PAYER} value={row.entry[key] ?? undefined} onChange={(value) => patch(row, { [key]: value ?? null })} />
        {row.entry[key] === 'other' && <Input size="small" aria-label={`${name(row)}其他的${title}`} maxLength={100} value={row.entry[otherKey] ?? ''} onChange={(e) => patch(row, { [otherKey]: e.target.value })} />}
      </Flex>
    ),
  });

  return (
    <section aria-label={`附件三　${REPAIR_ANNEX_TITLE}`}>
      <h3 className="type-section-title">附件三　{REPAIR_ANNEX_TITLE}</h3>
      <Flex vertical gap="middle">
        <Table<RepairRow>
          size="small"
          rowKey="key"
          pagination={false}
          scroll={{ x: 'max-content' }}
          dataSource={rows}
          columns={[
            { title: '區域', dataIndex: 'area', width: 110 },
            {
              title: '設備或設施',
              width: 130,
              render: (_, row) =>
                row.extra === null ? row.item : <Input size="small" aria-label={`其他第 ${row.extra + 1} 列的設備或設施`} maxLength={100} value={row.item} onChange={(e) => patch(row, { item: e.target.value })} />,
            },
            { title: '數量', width: 80, render: (_, row) => <Input size="small" aria-label={`${name(row)}的數量`} maxLength={20} value={row.entry.quantity ?? ''} onChange={(e) => patch(row, { quantity: e.target.value })} /> },
            {
              title: '點交狀態',
              width: 130,
              render: (_, row) => <Select size="small" allowClear placeholder="請選擇" className={styles.full} aria-label={`${name(row)}的點交狀態`} options={HANDOVER} value={row.entry.handover ?? undefined} onChange={(value) => patch(row, { handover: value ?? null })} />,
            },
            payer('損壞責任歸屬', 'damage', 'damageOther'),
            payer('修繕費用之負擔', 'cost', 'costOther'),
            { title: '備註', width: 160, render: (_, row) => <Input size="small" aria-label={`${name(row)}的備註`} maxLength={200} value={row.entry.note ?? ''} onChange={(e) => patch(row, { note: e.target.value })} /> },
            {
              title: '移除',
              width: 60,
              render: (_, row) =>
                row.extra === null ? null : (
                  <Button size="small" type="link" danger icon={<DeleteOutlined />} aria-label={`移除${name(row)}`} onClick={() => onChange({ ...annex, extras: annex.extras.filter((_entry, index) => index !== row.extra) })} />
                ),
            },
          ]}
        />
        <div>
          <Button size="small" icon={<PlusOutlined />} onClick={() => onChange({ ...annex, extras: [...annex.extras, { item: '' }] })}>
            新增設備或設施
          </Button>
        </div>
        <Form layout="vertical" size="small" component="div">
          <Form.Item label="修繕聯絡方式" required className={styles.flush}>
            <Radio.Group
              aria-label="修繕聯絡方式"
              value={annex.contact}
              onChange={(e) => onChange({ ...annex, contact: e.target.value })}
              options={[{ value: 'clause', label: '同契約第二十三條的基本資料' }, { value: 'other', label: '其他聯絡方式' }]}
            />
            {annex.contact === 'other' && <Input aria-label="其他修繕聯絡方式" maxLength={200} value={annex.contactNote} onChange={(e) => onChange({ ...annex, contactNote: e.target.value })} />}
          </Form.Item>
        </Form>
        <Typography.Text type="secondary">只填有約定的設備。沒有填的列在附件上留空白。</Typography.Text>
        <Remaining issues={repairAnnexIssues(annex)} />
      </Flex>
    </section>
  );
}
