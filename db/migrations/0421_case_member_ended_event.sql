-- 換承租人之後重新送簽，前一位承租人的成員資格結束（#1268，ADR-0023 決議 5 的 2026-12-22 修訂）
--
-- org.case_events 的 type 多一種 member_ended：送簽時關閉前一位承租人的成員列，不刪列。payload 只放關係與 party 編號。
-- 不用 member_replaced：它代表同一個人更正 email，附件二的收件人與送簽會沿著它找現在的人，換人不得混在一起。
-- 只放寬檢查條件，不改既有的列。
ALTER TABLE org.case_events DROP CONSTRAINT case_events_type_check;
ALTER TABLE org.case_events ADD CONSTRAINT case_events_type_check CHECK (type IN (
    'created', 'succeeded', 'migrated', 'input_rejected',
    'contract_sent', 'contract_completed', 'contract_declined', 'contract_voided',
    'aborted', 'move_out_started', 'move_out_cancelled', 'move_out_inspection_completed',
    'advanced_after_notice', 'closed', 'paper_contract_registered', 'terminated', 'expired',
    'handed_over', 'member_added', 'contract_attached', 'member_replaced', 'member_ended',
    'document_sent', 'document_completed', 'document_declined', 'document_voided', 'document_attached',
    'lessor_notified', 'assignee_changed', 'sublease_consent_delivery'));
