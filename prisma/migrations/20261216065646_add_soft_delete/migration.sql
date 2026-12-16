/*
  Warnings:

  - A unique constraint covering the columns `[balita_id,tanggal_catat]` on the table `rekam_pertumbuhan` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "follow_up_konsultasi_id_idx";

-- AlterTable
ALTER TABLE "balita" ADD COLUMN     "deleted_at" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "rekam_pertumbuhan_balita_id_tanggal_catat_key" ON "rekam_pertumbuhan"("balita_id", "tanggal_catat");
