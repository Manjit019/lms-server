-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "description" TEXT,
ADD COLUMN     "logo_key" TEXT,
ADD COLUMN     "settings" JSONB NOT NULL DEFAULT '{}';
