ALTER TABLE `AppSettings`
  ADD COLUMN `openaiApiKeyEncrypted` TEXT NULL,
  ADD COLUMN `openaiModel` VARCHAR(191) NOT NULL DEFAULT 'gpt-4o-mini',
  ADD COLUMN `anthropicApiKeyEncrypted` TEXT NULL,
  ADD COLUMN `anthropicModel` VARCHAR(191) NOT NULL DEFAULT 'claude-haiku-4-5-20251001';
