-- AlterTable
ALTER TABLE "MonthlyPayment" ADD COLUMN "batchId" TEXT;

-- CreateIndex
CREATE INDEX "MonthlyPayment_batchId_idx" ON "MonthlyPayment"("batchId");
