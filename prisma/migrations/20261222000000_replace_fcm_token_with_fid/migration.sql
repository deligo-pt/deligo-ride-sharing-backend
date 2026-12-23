-- Push targets move from FCM registration tokens to Firebase Installation IDs (FIDs).
-- Stored tokens cannot be converted to FIDs, so they are dropped. Apps register a FID again.

-- AlterTable
ALTER TABLE "users" DROP COLUMN "fcmToken",
ADD COLUMN     "fid" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "users_fid_key" ON "users"("fid");
