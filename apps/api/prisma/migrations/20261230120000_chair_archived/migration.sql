-- Chairs can be archived. Every existing chair stays open; an API older than this column ignores it.
ALTER TABLE `Chair` ADD COLUMN `archived` BOOLEAN NOT NULL DEFAULT false;
