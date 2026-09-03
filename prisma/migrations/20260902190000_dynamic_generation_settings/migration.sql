ALTER TABLE `AppSettings`
  ADD COLUMN `altTextLength` VARCHAR(191) NOT NULL DEFAULT 'balanced',
  ADD COLUMN `brandNameUsage` VARCHAR(191) NOT NULL DEFAULT 'relevant',
  ADD COLUMN `mentionColors` BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN `mentionMaterials` BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN `includeVisibleText` BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN `avoidGenericPhrases` BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN `approvalMode` VARCHAR(191) NOT NULL DEFAULT 'automatic',
  ADD COLUMN `maxAutoImages` INTEGER NOT NULL DEFAULT 25,
  ADD COLUMN `creditWarningThreshold` INTEGER NOT NULL DEFAULT 5;
