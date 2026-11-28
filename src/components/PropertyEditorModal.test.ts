// @vitest-environment node
import { createElement } from 'react';
import { Form } from 'antd';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { propertyGroup, registration } from '@/components/registration/registration-fixtures';
import { EQUIPMENT_AFTER_ESTABLISHED_NOTE, propertyEditorMode, type PropertyEditing } from '@/lib/properties/editor-form';
import type { EquipmentVocabularyItem } from '@/lib/types';
import { EquipmentSection } from './PropertyEditorModal';

// 物件登錄與編輯表單的設備欄位（MIL-222 畫面段）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。
// 物件成立之前不能新增設備：登錄新物件與編輯登錄申請都不顯示設備欄位，編輯已成立的物件照舊顯示。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

const VOCABULARY = [{ name: '冷氣' }, { name: '洗衣機' }] as EquipmentVocabularyItem[];

function renderSection(editing: PropertyEditing): string {
  const section = createElement(EquipmentSection, {
    mode: propertyEditorMode(editing),
    vocabulary: VOCABULARY,
    onAddCustom: async () => true,
  });
  return renderToStaticMarkup(createElement(Form, null, section));
}

describe('登錄新物件的表單', () => {
  it('沒有設備欄位，改放一句說明', () => {
    const html = renderSection('new');
    expect(html).not.toContain('附屬設備');
    expect(html).not.toContain('冷氣');
    expect(html).not.toContain('新增項目');
    expect(html).toContain(EQUIPMENT_AFTER_ESTABLISHED_NOTE);
  });
});

describe('編輯登錄申請的表單', () => {
  it('沒有設備欄位，也沒有說明', () => {
    const html = renderSection(registration('R1', 'under_review', { equipment: [{ name: '冷氣', quantity: 2 }] }));
    expect(html).not.toContain('附屬設備');
    expect(html).not.toContain('冷氣');
    expect(html).not.toContain(EQUIPMENT_AFTER_ESTABLISHED_NOTE);
  });
});

describe('編輯已成立物件的表單', () => {
  it('顯示設備欄位與詞彙庫項目', () => {
    const unit = propertyGroup('P1', 'property').units[0];
    const html = renderSection(unit);
    expect(html).toContain('附屬設備');
    expect(html).toContain('冷氣');
    expect(html).toContain('洗衣機');
    expect(html).toContain('新增項目');
    expect(html).not.toContain(EQUIPMENT_AFTER_ESTABLISHED_NOTE);
  });
});
