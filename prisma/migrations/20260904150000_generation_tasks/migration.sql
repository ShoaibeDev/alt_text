CREATE TABLE `GenerationTask` (
    `id` VARCHAR(191) NOT NULL,
    `generationJobId` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `imageType` VARCHAR(191) NOT NULL,
    `imageId` VARCHAR(191) NOT NULL,
    `generationMode` VARCHAR(191) NOT NULL DEFAULT 'ai',
    `status` VARCHAR(191) NOT NULL DEFAULT 'queued',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `errorCode` VARCHAR(191) NULL,
    `errorMessage` TEXT NULL,
    `generatedAltText` TEXT NULL,
    `creditsReserved` INTEGER NOT NULL DEFAULT 0,
    `creditsUsed` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `startedAt` DATETIME(3) NULL,
    `completedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `GenerationTask_generationJobId_imageType_imageId_key`(`generationJobId`, `imageType`, `imageId`),
    INDEX `GenerationTask_generationJobId_status_idx`(`generationJobId`, `status`),
    INDEX `GenerationTask_shop_status_idx`(`shop`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `GenerationTask`
    ADD CONSTRAINT `GenerationTask_generationJobId_fkey`
    FOREIGN KEY (`generationJobId`) REFERENCES `GenerationJob`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;
