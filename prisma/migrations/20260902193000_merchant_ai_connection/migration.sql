ALTER TABLE `AppSettings`
  ADD COLUMN `aiProvider` VARCHAR(191) NOT NULL DEFAULT 'gemini',
  ADD COLUMN `aiModel` VARCHAR(191) NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  ADD COLUMN `aiApiKeyEncrypted` TEXT NULL;
