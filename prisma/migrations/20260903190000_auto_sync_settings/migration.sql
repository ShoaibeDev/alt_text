ALTER TABLE `AppSettings`
    ADD COLUMN `autoSyncProducts` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `autoSyncOtherImages` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `lastAutoSyncAt` DATETIME(3) NULL;
