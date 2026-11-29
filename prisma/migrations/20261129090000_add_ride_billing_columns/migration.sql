-- AlterTable
ALTER TABLE "rides" ADD COLUMN     "promoDiscount" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "zoneSurcharges" JSONB NOT NULL DEFAULT '[]';
