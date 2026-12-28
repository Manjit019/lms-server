-- CreateEnum
CREATE TYPE "export_status" AS ENUM ('PENDING', 'PROCESSING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "org_daily_stats" (
    "org_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "enrollments" INTEGER NOT NULL DEFAULT 0,
    "completions" INTEGER NOT NULL DEFAULT 0,
    "lessons_completed" INTEGER NOT NULL DEFAULT 0,
    "quiz_attempts" INTEGER NOT NULL DEFAULT 0,
    "quiz_passed" INTEGER NOT NULL DEFAULT 0,
    "certificates_issued" INTEGER NOT NULL DEFAULT 0,
    "active_learners" INTEGER NOT NULL DEFAULT 0,
    "active_seconds" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "org_daily_stats_pkey" PRIMARY KEY ("org_id","day")
);

-- CreateTable
CREATE TABLE "course_daily_stats" (
    "org_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "enrollments" INTEGER NOT NULL DEFAULT 0,
    "completions" INTEGER NOT NULL DEFAULT 0,
    "lessons_completed" INTEGER NOT NULL DEFAULT 0,
    "quiz_attempts" INTEGER NOT NULL DEFAULT 0,
    "quiz_passed" INTEGER NOT NULL DEFAULT 0,
    "certificates_issued" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "course_daily_stats_pkey" PRIMARY KEY ("course_id","day")
);

-- CreateTable
CREATE TABLE "report_exports" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "requested_by_id" UUID,
    "report" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "status" "export_status" NOT NULL DEFAULT 'PENDING',
    "file_key" TEXT,
    "file_name" TEXT,
    "size_bytes" INTEGER,
    "row_count" INTEGER,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "report_exports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "course_daily_stats_org_id_day_idx" ON "course_daily_stats"("org_id", "day");

-- CreateIndex
CREATE INDEX "report_exports_org_id_requested_by_id_created_at_idx" ON "report_exports"("org_id", "requested_by_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "org_daily_stats" ADD CONSTRAINT "org_daily_stats_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_daily_stats" ADD CONSTRAINT "course_daily_stats_course_id_org_id_fkey" FOREIGN KEY ("course_id", "org_id") REFERENCES "courses"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ===== Row-level security =====
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['org_daily_stats', 'course_daily_stats', 'report_exports'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      $p$CREATE POLICY tenant_isolation ON %I
         USING (org_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
         WITH CHECK (org_id = NULLIF(current_setting('app.current_org', true), '')::uuid)$p$,
      t
    );
  END LOOP;
END $$;