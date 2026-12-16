-- ADR-014: a Fleet Manager may belong to several Operators at once. What stays unique is one
-- non-REMOVED membership per User and Operator. A Driver's single association, single assignment and
-- a Vehicle's single Driver are unchanged.
CREATE UNIQUE INDEX "operator_members_userId_tvdeOperatorId_live_key"
  ON "operator_members"("userId", "tvdeOperatorId")
  WHERE "status" <> 'REMOVED';

DROP INDEX IF EXISTS "operator_members_userId_live_key";
