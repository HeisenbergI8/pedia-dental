-- A free trial waits for its Owner's first sign-in. Trials already running keep their dates; an API older than this
-- column reads a waiting one as a trial ending on its sign-in deadline.
ALTER TABLE `Subscription` ADD COLUMN `trialWaiting` BOOLEAN NOT NULL DEFAULT false;
