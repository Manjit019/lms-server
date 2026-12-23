-- CreateEnum
CREATE TYPE "user_theme" AS ENUM ('SYSTEM', 'LIGHT', 'DARK');

-- AlterEnum
ALTER TYPE "email_token_type" ADD VALUE 'CHANGE_EMAIL';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "avatar_key" TEXT,
ADD COLUMN     "bio" TEXT,
ADD COLUMN     "locale" TEXT NOT NULL DEFAULT 'en',
ADD COLUMN     "new_email" TEXT,
ADD COLUMN     "theme" "user_theme" NOT NULL DEFAULT 'SYSTEM',
ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'UTC';
