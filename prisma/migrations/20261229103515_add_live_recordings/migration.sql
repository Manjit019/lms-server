-- CreateEnum
CREATE TYPE "live_recording_status" AS ENUM ('STARTING', 'RECORDING', 'PROCESSING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "live_recordings" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "egress_id" TEXT NOT NULL,
    "started_by_id" UUID,
    "status" "live_recording_status" NOT NULL DEFAULT 'STARTING',
    "file_key" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "lesson_id" UUID,
    "duration_seconds" INTEGER,
    "size_bytes" BIGINT,
    "error" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "live_recordings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "live_recordings_egress_id_key" ON "live_recordings"("egress_id");

-- CreateIndex
CREATE INDEX "live_recordings_session_id_started_at_idx" ON "live_recordings"("session_id", "started_at");

-- CreateIndex
CREATE INDEX "live_recordings_org_id_started_at_idx" ON "live_recordings"("org_id", "started_at");

-- CreateIndex
CREATE INDEX "live_recordings_lesson_id_idx" ON "live_recordings"("lesson_id");

-- AddForeignKey
ALTER TABLE "live_recordings" ADD CONSTRAINT "live_recordings_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_recordings" ADD CONSTRAINT "live_recordings_session_id_org_id_fkey" FOREIGN KEY ("session_id", "org_id") REFERENCES "live_sessions"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ===== Row-level security =====
ALTER TABLE live_recordings ENABLE ROW LEVEL SECURITY;
ALTER TABLE live_recordings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON live_recordings
  USING (org_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.current_org', true), '')::uuid);