-- AlterTable
ALTER TABLE `ProductImage`
  ADD COLUMN `variantLabel` VARCHAR(191) NULL,
  ADD COLUMN `position` INTEGER NOT NULL DEFAULT 1;
