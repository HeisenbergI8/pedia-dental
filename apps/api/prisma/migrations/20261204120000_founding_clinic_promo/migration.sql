-- Founding Clinic Promo: free setup slots (0 = off) and, on each sign-up, the setup fee its slot replaced.
-- AlterTable
ALTER TABLE `PlatformSettings` ADD COLUMN `foundingSlotsLeft` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `Signup` ADD COLUMN `quoteListSetupFee` INTEGER NULL;
