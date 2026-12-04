-- Founding Clinic Promo: the founding slots in all, beside the slots left. Existing data starts with total = left.
-- AlterTable
ALTER TABLE `PlatformSettings` ADD COLUMN `foundingSlotsTotal` INTEGER NOT NULL DEFAULT 0;

UPDATE `PlatformSettings` SET `foundingSlotsTotal` = `foundingSlotsLeft`;
