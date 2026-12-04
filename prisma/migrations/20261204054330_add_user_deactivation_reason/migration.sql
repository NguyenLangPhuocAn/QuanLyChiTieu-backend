-- AlterTable
ALTER TABLE `users` ADD COLUMN `deactivation_reason` ENUM('SELF', 'ADMIN') NULL;
