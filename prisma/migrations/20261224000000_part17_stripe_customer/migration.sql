-- AlterTable
ALTER TABLE "customer_profiles" ADD COLUMN "stripeCustomerId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "customer_profiles_stripeCustomerId_key" ON "customer_profiles"("stripeCustomerId");
