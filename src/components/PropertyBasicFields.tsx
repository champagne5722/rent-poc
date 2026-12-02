'use client';

import type { ReactNode } from 'react';
import { Col, Flex, Form, Input, InputNumber, Row, Select } from 'antd';
import { PROPERTY_TYPES } from '@/lib/types';
import styles from './PropertyBasicFields.module.css';

// 物件的基本資料欄位（#273）：登錄頁（PropertyNewPage）與編輯用的 Modal（PropertyEditorModal）共用。
// 名稱、地址、型態、坪數、預設租金、備註，共 6 個欄位。兩邊的驗證完全相同，包括離開欄位時才檢查
// （validateTrigger="onBlur" 在呼叫端的 Form 上設定，docs/agents/frontend-guidance.md F8）。
// beforeNote：放在預設租金與備註之間的內容。Modal 的設備區放這裡。
// 必須放在 Form 裡面。

export default function PropertyBasicFields({ beforeNote, columns = false }: { beforeNote?: ReactNode; columns?: boolean }) {
  const typeField = (
    <Form.Item name="type" label="型態">
      <Select className={columns ? styles.fullWidth : styles.typeSelect} options={PROPERTY_TYPES.map((t) => ({ value: t, label: t }))} />
    </Form.Item>
  );
  const sizeField = (
    <Form.Item name="size" label="坪數">
      <InputNumber min={0} className={columns ? styles.fullWidth : styles.sizeInput} />
    </Form.Item>
  );
  const rentField = (
    <Form.Item name="default_rent" label="預設租金（元/月）">
      <InputNumber min={0} step={1000} className={columns ? styles.fullWidth : styles.rentInput} />
    </Form.Item>
  );
  return (
    <>
      <Form.Item name="name" label="物件名稱" rules={[{ required: true, message: '請輸入名稱' }]}>
        <Input placeholder="例：大安區溫馨兩房" />
      </Form.Item>
      <Form.Item name="address" label="完整地址" rules={[{ required: true, message: '請輸入地址' }]}>
        <Input placeholder="例：台北市大安區和平東路二段 100 號 3 樓" />
      </Form.Item>
      {/* 型態、坪數、預設租金都是短欄位，而且描述同一個物件的規格，所以同一排。
          columns：登錄頁用三等分的欄，各自撐滿，窄螢幕時各佔一排。編輯 Modal 維持固定寬度的欄位 */}
      {columns ? (
        <Row gutter={16}>
          <Col xs={24} sm={8}>
            {typeField}
          </Col>
          <Col xs={24} sm={8}>
            {sizeField}
          </Col>
          <Col xs={24} sm={8}>
            {rentField}
          </Col>
        </Row>
      ) : (
        <Flex gap="large" wrap>
          {typeField}
          {sizeField}
          {rentField}
        </Flex>
      )}
      {beforeNote}
      <Form.Item name="note" label="備註">
        <Input.TextArea rows={2} />
      </Form.Item>
    </>
  );
}
