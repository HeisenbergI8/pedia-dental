-- Free trial: the first locked day, whether the trial holds a founding slot, and the trial's own pause cause.
-- AlterTable
ALTER TABLE `Subscription` MODIFY `pause` ENUM('overdue', 'cancelled', 'manual', 'trial') NULL,
    ADD COLUMN `trialEndsOn` DATE NULL,
    ADD COLUMN `trialSlot` BOOLEAN NOT NULL DEFAULT false;
