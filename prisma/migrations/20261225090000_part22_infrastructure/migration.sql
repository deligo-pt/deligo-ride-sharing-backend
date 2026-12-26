-- Part 22: an error row can be found from the request id in the response.
ALTER TABLE "error_logs" ADD COLUMN "requestId" TEXT,
ADD COLUMN "correlationId" TEXT;

-- CreateIndex
CREATE INDEX "error_logs_requestId_idx" ON "error_logs"("requestId");

-- CreateIndex
CREATE INDEX "rides_createdAt_idx" ON "rides"("createdAt");

-- CreateIndex
CREATE INDEX "users_role_status_idx" ON "users"("role", "status");
