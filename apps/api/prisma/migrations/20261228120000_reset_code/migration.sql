-- A texted reset's 6-digit code: its wrong tries. Null: a link (invites, desk QR codes, and a code once exchanged).
ALTER TABLE `PortalLink` ADD COLUMN `codeTries` INTEGER NULL;
