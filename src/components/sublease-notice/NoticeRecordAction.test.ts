// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it } from 'vitest';
import { NOTICE_METHOD_LABELS, OWNER_NOTICE_RECORD_ERRORS, OWNER_NOTICE_RECORD_TEXT } from '@/lib/labels/lease-family-labels';
import NoticeRecordAction, { NoticeRecordFormView, type RecordState } from './NoticeRecordAction';

// 「記錄書面通知」的入口與視窗內容（MIL-259 畫面段）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面。
// 視窗關閉時 antd 不輸出內容，所以入口與表單內容分開測。

const idle: RecordState = { busy: false, failure: null, onSubmit: async () => true, onDismissFailure: () => undefined };

const html = (node: ReturnType<typeof createElement>): string => renderToStaticMarkup(createElement(AntApp, null, node));

describe('入口', () => {
  it('一個按鈕，文字是「記錄書面通知」，視窗關閉時沒有表單', () => {
    const out = html(createElement(NoticeRecordAction, { record: idle, primary: true }));
    expect(out).toContain(`<span>${OWNER_NOTICE_RECORD_TEXT.button}</span>`);
    expect(out).not.toContain(OWNER_NOTICE_RECORD_TEXT.modalNotice);
  });

  it('尚未通知時是主要按鈕，已寄出時是次要按鈕', () => {
    expect(html(createElement(NoticeRecordAction, { record: idle, primary: true }))).toContain('ant-btn-primary');
    expect(html(createElement(NoticeRecordAction, { record: idle, primary: false }))).not.toContain('ant-btn-primary');
  });
});

describe('視窗內的表單', () => {
  const out = html(createElement(NoticeRecordFormView, { record: idle, onCancel: () => undefined, onDone: () => undefined, today: '2026-12-05' }));

  it('每個欄位有看得見的 label，日期預設今天且不能選未來', () => {
    for (const label of [OWNER_NOTICE_RECORD_TEXT.notifiedOn, OWNER_NOTICE_RECORD_TEXT.method, OWNER_NOTICE_RECORD_TEXT.note, OWNER_NOTICE_RECORD_TEXT.evidence]) {
      expect(out).toContain(label);
    }
    expect(out).toContain('value="2026-12-05"');
    expect(out).toContain('max="2026-12-05"');
  });

  it('憑證只收 PDF，說明 10 MB 以內，並說明屋主看不到憑證與備註', () => {
    expect(out).toContain('accept="application/pdf"');
    expect(out).toContain(OWNER_NOTICE_RECORD_TEXT.evidenceHint);
    expect(out).toContain(OWNER_NOTICE_RECORD_TEXT.noteHint);
  });

  it('寫明平台只記錄事實、記錄後不能修改，沒有「已送達」', () => {
    expect(out).toContain(OWNER_NOTICE_RECORD_TEXT.modalNotice);
    expect(out).toContain(OWNER_NOTICE_RECORD_TEXT.confirmNote);
    expect(out).not.toContain('已送達');
  });

  it('有取消與記錄兩個按鈕', () => {
    // antd 在兩個中文字的按鈕文字中間加一個空白
    expect(out).toMatch(/<span>取\s?消<\/span>/);
    expect(out).toMatch(/<span>記\s?錄<\/span>/);
  });

  it('送出中：記錄按鈕 loading。失敗時顯示固定文字', () => {
    const busy = html(createElement(NoticeRecordFormView, { record: { ...idle, busy: true, failure: '記錄失敗，請稍後再試。' }, onCancel: () => undefined, onDone: () => undefined }));
    expect(busy).toContain('ant-btn-loading');
    expect(busy).toContain('記錄失敗，請稍後再試。');
  });

  it('通知方式沒選而按過「記錄」：欄位帶 aria-invalid，aria-describedby 指向錯誤文字（F12）', () => {
    const bad = html(createElement(NoticeRecordFormView, { record: idle, onCancel: () => undefined, onDone: () => undefined, today: '2026-12-05', initialSubmitted: true }));
    const input = /<input[^>]*role="combobox"[^>]*>/.exec(bad)?.[0] ?? '';
    expect(input).toContain('aria-invalid="true"');
    const id = /id="([^"]+-notice-method)"/.exec(input)?.[1];
    expect(id).toBeTruthy();
    expect(input).toContain(`aria-describedby="${id}-error"`);
    expect(bad).toContain(`<span id="${id}-error"`);
    expect(bad).toContain(OWNER_NOTICE_RECORD_ERRORS.methodRequired);
  });

  it('通知方式沒有錯誤時：不帶 aria-invalid，也不引用錯誤文字', () => {
    const input = /<input[^>]*role="combobox"[^>]*>/.exec(out)?.[0] ?? '';
    expect(input).not.toContain('aria-invalid');
    expect(input).not.toContain('aria-describedby');
  });

  it('四種通知方式的文字固定', () => {
    expect(Object.values(NOTICE_METHOD_LABELS)).toEqual(['掛號信', '存證信函', '當面交付並簽收', '其他']);
  });
});
