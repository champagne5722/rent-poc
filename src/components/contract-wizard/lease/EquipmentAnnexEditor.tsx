'use client';

// 設備附件的編輯表格（ADR-0008、#516、#517）。建約時由租賃單位裡使用中的動產帶入，送簽時隨合約凍結。
// 加列只能挑動產：主辦組織自己的，或屋主放在同一個租賃單位的；沒有時當場登記一筆自己的。
// 項目與提供者由動產決定，不能改。能改的是數量、修繕責任與備註，只改這份合約，不回寫動產。

import { useCallback, useEffect, useState } from 'react';
import { Button, Flex, Form, Input, InputNumber, Modal, Select, Space, Table, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { ANNEX_QUANTITY_MAX, annexRowOf, type AnnexMovable } from '@/lib/equipment';
import {
  EQUIPMENT_PROVIDER_LABELS,
  REPAIR_RESPONSIBILITIES,
  REPAIR_RESPONSIBILITY_LABELS,
  type EquipmentAnnexRow,
  type EquipmentVocabularyItem,
  type Movable,
  type MovableCategory,
} from '@/lib/types';
import styles from '../steps.module.css';

/** 帶入的結果是 0 列時，附件會寫什麼、下一步做什麼（#461 定案 D6）。 */
export const EMPTY_ANNEX_TEXT = '合約會寫「無附屬設備」。房子裡有設備時，請先登記動產，再加進這張清單。';

const movableLabel = (m: Pick<AnnexMovable, 'kindName' | 'model' | 'quantity'>) => `${m.kindName}${m.model ? `（${m.model}）` : ''}${m.quantity > 1 ? ` ×${m.quantity}` : ''}`;

/** 加列選單：還沒在附件裡的動產，依提供者分組。沒有第二種來源時不顯示空的分組。 */
export function annexPickOptions(movables: readonly AnnexMovable[], rows: readonly EquipmentAnnexRow[]) {
  const taken = new Set(rows.map((r) => r.movableId));
  return (['host', 'owner'] as const)
    .map((provider) => ({
      label: EQUIPMENT_PROVIDER_LABELS[provider],
      options: movables.filter((m) => m.provider === provider && !taken.has(m.movableId)).map((m) => ({ value: m.movableId, label: movableLabel(m) })),
    }))
    .filter((group) => group.options.length > 0);
}

interface RegisterValues {
  categoryId: string;
  kindId: string;
  name?: string;
  quantity?: number;
}

/** 當場登記一筆自己的動產，放在這個租賃單位。只有類別、種類、型號、數量四個欄位。 */
function RegisterMovableModal({ rentalUnitId, onClose, onRegistered }: { rentalUnitId: string; onClose: () => void; onRegistered: (movable: AnnexMovable) => void }) {
  const [form] = Form.useForm<RegisterValues>();
  const [kinds, setKinds] = useState<EquipmentVocabularyItem[]>([]);
  const [categories, setCategories] = useState<MovableCategory[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const categoryId = Form.useWatch('categoryId', form);
  const service = categories.find((c) => c.id === categoryId)?.nature === 'service';

  useEffect(() => {
    fetch('/api/equipment-vocabulary')
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const json = (await r.json()) as { data: EquipmentVocabularyItem[]; categories: MovableCategory[] };
        setKinds(json.data);
        setCategories(json.categories);
      })
      .catch(() => setError('動產的種類載入失敗，請關閉後再試一次'));
  }, []);

  const save = async (values: RegisterValues) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/movables', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind_id: values.kindId, name: values.name ?? null, rental_unit_id: rentalUnitId, ...(service ? {} : { quantity: values.quantity ?? 1 }) }),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: Movable; error?: string };
      if (!res.ok || !json.data) {
        setError(json.error ?? '登記失敗，請再試一次');
        return;
      }
      const m = json.data;
      onRegistered({ movableId: m.id, provider: 'host', kindName: m.kind_name, model: m.name, quantity: m.quantity, nature: m.category_nature });
    } catch {
      setError('登記失敗，請再試一次');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="登記新動產" open onCancel={onClose} onOk={() => form.submit()} okText="登記並加入附件" cancelText="取消" confirmLoading={saving}>
      <Form
        form={form}
        layout="vertical"
        initialValues={{ quantity: 1 }}
        validateTrigger="onBlur"
        scrollToFirstError={{ focus: true, block: 'center' }}
        onFinish={(values) => void save(values)}
      >
        <Form.Item name="categoryId" label="類別" rules={[{ required: true, message: '請選擇類別' }]}>
          <Select options={categories.map((c) => ({ value: c.id, label: c.name }))} onChange={() => form.setFieldValue('kindId', undefined)} />
        </Form.Item>
        <Form.Item name="kindId" label="種類" extra="種類登記後不能改。" rules={[{ required: true, message: '請選擇種類' }]}>
          <Select disabled={!categoryId} options={kinds.filter((k) => k.category_id === categoryId).map((k) => ({ value: k.id, label: k.name }))} />
        </Form.Item>
        <Form.Item name="name" label="名稱或型號（選填）">
          <Input maxLength={100} />
        </Form.Item>
        {!service && (
          <Form.Item name="quantity" label="數量">
            <InputNumber min={1} max={ANNEX_QUANTITY_MAX} precision={0} />
          </Form.Item>
        )}
        {error && (
          <Typography.Text type="danger" role="alert">
            {error}
          </Typography.Text>
        )}
      </Form>
    </Modal>
  );
}

export default function EquipmentAnnexEditor({ contractId, rows, onChange }: { contractId: string; rows: EquipmentAnnexRow[]; onChange: (rows: EquipmentAnnexRow[]) => void }) {
  const [source, setSource] = useState<{ rental_unit_id: string; movables: AnnexMovable[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [registering, setRegistering] = useState(false);

  const load = useCallback(() => {
    fetch(`/api/contracts/${contractId}/equipment`)
      .then(async (r) => {
        if (!r.ok) throw new Error();
        setSource(((await r.json()) as { data: { rental_unit_id: string; movables: AnnexMovable[] } }).data);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [contractId]);
  useEffect(load, [load]);

  const patch = (index: number, values: Partial<EquipmentAnnexRow>) => onChange(rows.map((row, i) => (i === index ? { ...row, ...values } : row)));
  const add = (movable: AnnexMovable) => onChange([...rows, annexRowOf(movable)]);
  const options = annexPickOptions(source?.movables ?? [], rows);

  return (
    <Flex vertical gap="small">
      <Table<EquipmentAnnexRow>
        size="small"
        rowKey="movableId"
        dataSource={rows}
        pagination={false}
        locale={{ emptyText: EMPTY_ANNEX_TEXT }}
        columns={[
          { title: '項目', dataIndex: 'name' },
          { title: '提供者', width: 110, render: (_, row) => EQUIPMENT_PROVIDER_LABELS[row.provider] },
          {
            title: '數量',
            width: 90,
            render: (_, row, index) => (
              <InputNumber
                size="small"
                min={1}
                max={ANNEX_QUANTITY_MAX}
                precision={0}
                className={styles.full}
                aria-label={`${row.name}的數量`}
                value={row.quantity}
                onChange={(v) => patch(index, { quantity: v ?? 1 })}
              />
            ),
          },
          {
            title: '修繕責任',
            width: 110,
            render: (_, row, index) => (
              <Select
                size="small"
                className={styles.full}
                aria-label={`${row.name}的修繕責任`}
                value={row.repair}
                onChange={(v) => patch(index, { repair: v })}
                options={REPAIR_RESPONSIBILITIES.map((r) => ({ value: r, label: REPAIR_RESPONSIBILITY_LABELS[r] }))}
              />
            ),
          },
          {
            title: '備註',
            render: (_, row, index) => (
              <Input size="small" placeholder="選填" aria-label={`${row.name}的備註`} value={row.note} onChange={(e) => patch(index, { note: e.target.value })} />
            ),
          },
          {
            title: '操作',
            width: 64,
            render: (_, row, index) => (
              <Button size="small" type="link" danger aria-label={`從附件移除${row.name}`} onClick={() => onChange(rows.filter((_row, i) => i !== index))}>
                移除
              </Button>
            ),
          },
        ]}
      />
      <Space wrap>
        <Select
          size="small"
          showSearch={{ optionFilterProp: 'label' }}
          className={styles.vocabPick}
          aria-label="挑一件動產加列"
          placeholder="挑一件動產加列"
          value={null}
          disabled={!source}
          notFoundContent="這個租賃單位沒有其他動產"
          options={options}
          onChange={(id: string | null) => {
            const movable = source?.movables.find((m) => m.movableId === id);
            if (movable) add(movable);
          }}
        />
        <Button size="small" icon={<PlusOutlined />} disabled={!source} onClick={() => setRegistering(true)}>
          登記新動產
        </Button>
      </Space>
      {failed && (
        <Typography.Text type="danger" role="alert">
          動產載入失敗，暫時不能加列。
          <Button size="small" type="link" onClick={load}>
            再試一次
          </Button>
        </Typography.Text>
      )}
      {registering && source && (
        <RegisterMovableModal
          rentalUnitId={source.rental_unit_id}
          onClose={() => setRegistering(false)}
          onRegistered={(movable) => {
            setSource({ ...source, movables: [...source.movables, movable] });
            add(movable);
            setRegistering(false);
          }}
        />
      )}
    </Flex>
  );
}
