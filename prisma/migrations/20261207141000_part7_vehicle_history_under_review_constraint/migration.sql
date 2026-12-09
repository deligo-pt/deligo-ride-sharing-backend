-- Part 7: allow the explicit document UNDER_REVIEW history action.
ALTER TABLE "vehicle_history" DROP CONSTRAINT "vehicle_history_document_action_chk";

ALTER TABLE "vehicle_history" ADD CONSTRAINT "vehicle_history_document_action_chk"
CHECK (
  "documentId" IS NULL
  OR "action" IN (
    'DOCUMENT_ADDED',
    'DOCUMENT_REPLACED',
    'DOCUMENT_UNDER_REVIEW',
    'DOCUMENT_VERIFIED',
    'DOCUMENT_REJECTED',
    'DOCUMENT_EXPIRED'
  )
);
