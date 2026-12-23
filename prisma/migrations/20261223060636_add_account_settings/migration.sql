/*
  Warnings:

  - You are about to drop the column `new_email` on the `users` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "email_tokens" ADD COLUMN     "new_email" TEXT;

-- AlterTable
ALTER TABLE "users" DROP COLUMN "new_email";
