CREATE TABLE `Session` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `state` VARCHAR(191) NOT NULL,
    `isOnline` BOOLEAN NOT NULL DEFAULT false,
    `scope` TEXT NULL,
    `expires` DATETIME(3) NULL,
    `accessToken` TEXT NOT NULL,
    `userId` BIGINT NULL,
    `firstName` VARCHAR(191) NULL,
    `lastName` VARCHAR(191) NULL,
    `email` VARCHAR(191) NULL,
    `accountOwner` BOOLEAN NOT NULL DEFAULT false,
    `locale` VARCHAR(191) NULL,
    `collaborator` BOOLEAN NULL DEFAULT false,
    `emailVerified` BOOLEAN NULL DEFAULT false,
    `refreshToken` TEXT NULL,
    `refreshTokenExpires` DATETIME(3) NULL,
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AppSettings` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `defaultLanguage` VARCHAR(191) NOT NULL DEFAULT 'en',
    `tone` VARCHAR(191) NOT NULL DEFAULT 'professional',
    `contentCategory` VARCHAR(191) NOT NULL DEFAULT 'general',
    `brandDescription` TEXT NULL,
    `includeBrandName` BOOLEAN NOT NULL DEFAULT false,
    `targetKeywords` TEXT NULL,
    `forbiddenWords` TEXT NULL,
    `autoGenerateOnSync` BOOLEAN NOT NULL DEFAULT false,
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `AppSettings_shop_key`(`shop`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ShopBilling` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `planTier` VARCHAR(191) NOT NULL DEFAULT 'free',
    `creditBalance` INTEGER NOT NULL DEFAULT 30,
    `creditsGrantedTotal` INTEGER NOT NULL DEFAULT 30,
    `cycleStartedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `shopifySubscriptionId` VARCHAR(191) NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `ShopBilling_shop_key`(`shop`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ProductImage` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `shopifyImageId` VARCHAR(191) NOT NULL,
    `shopifyProductId` VARCHAR(191) NOT NULL,
    `productTitle` VARCHAR(191) NOT NULL,
    `productHandle` VARCHAR(191) NOT NULL,
    `productStatus` VARCHAR(191) NOT NULL,
    `productVendor` VARCHAR(191) NULL,
    `imageUrl` TEXT NOT NULL,
    `altText` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'not_generated',
    `updatedAt` DATETIME(3) NOT NULL,
    INDEX `ProductImage_shop_idx`(`shop`),
    UNIQUE INDEX `ProductImage_shop_shopifyImageId_key`(`shop`, `shopifyImageId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `OtherImage` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `shopifyFileId` VARCHAR(191) NOT NULL,
    `fileName` VARCHAR(191) NULL,
    `imageUrl` TEXT NOT NULL,
    `altText` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'not_generated',
    `updatedAt` DATETIME(3) NOT NULL,
    INDEX `OtherImage_shop_idx`(`shop`),
    UNIQUE INDEX `OtherImage_shop_shopifyFileId_key`(`shop`, `shopifyFileId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `GenerationJob` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(191) NOT NULL,
    `imagesTotal` INTEGER NOT NULL DEFAULT 0,
    `imagesSucceeded` INTEGER NOT NULL DEFAULT 0,
    `imagesFailed` INTEGER NOT NULL DEFAULT 0,
    `creditsUsed` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(191) NOT NULL DEFAULT 'running',
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `completedAt` DATETIME(3) NULL,
    INDEX `GenerationJob_shop_idx`(`shop`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
