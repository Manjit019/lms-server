-- CreateEnum
CREATE TYPE "live_stream_status" AS ENUM ('STARTING', 'LIVE', 'ENDING', 'ENDED', 'FAILED');

-- AlterEnum
ALTER TYPE "live_session_mode" ADD VALUE 'BROADCAST';

-- CreateTable
CREATE TABLE "live_streams" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "egress_id" TEXT NOT NULL,
    "started_by_id" UUID,
    "status" "live_stream_status" NOT NULL DEFAULT 'STARTING',
    "dir_key" TEXT NOT NULL,
    "unique_viewers" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "live_streams_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "live_streams_egress_id_key" ON "live_streams"("egress_id");

-- CreateIndex
CREATE INDEX "live_streams_session_id_started_at_idx" ON "live_streams"("session_id", "started_at");

-- AddForeignKey
ALTER TABLE "live_streams" ADD CONSTRAINT "live_streams_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_streams" ADD CONSTRAINT "live_streams_session_id_org_id_fkey" FOREIGN KEY ("session_id", "org_id") REFERENCES "live_sessions"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ===== Row-level security =====
ALTER TABLE live_streams ENABLE ROW LEVEL SECURITY;
ALTER TABLE live_streams FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON live_streams
  USING (org_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.current_org', true), '')::uuid);