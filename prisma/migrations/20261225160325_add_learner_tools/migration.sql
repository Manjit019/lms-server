-- CreateTable
CREATE TABLE "lesson_activity" (
    "org_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "lesson_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "first_viewed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_viewed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "view_count" INTEGER NOT NULL DEFAULT 1,
    "position_seconds" INTEGER NOT NULL DEFAULT 0,
    "time_spent_seconds" INTEGER NOT NULL DEFAULT 0,
    "last_heartbeat_at" TIMESTAMP(3),

    CONSTRAINT "lesson_activity_pkey" PRIMARY KEY ("lesson_id","user_id")
);

-- CreateTable
CREATE TABLE "learning_days" (
    "org_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "active_seconds" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "learning_days_pkey" PRIMARY KEY ("org_id","user_id","day")
);

-- CreateTable
CREATE TABLE "course_bookmarks" (
    "org_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_bookmarks_pkey" PRIMARY KEY ("course_id","user_id")
);

-- CreateTable
CREATE TABLE "lesson_bookmarks" (
    "org_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "lesson_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lesson_bookmarks_pkey" PRIMARY KEY ("lesson_id","user_id")
);

-- CreateTable
CREATE TABLE "lesson_notes" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "lesson_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "video_seconds" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lesson_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lesson_activity_user_id_last_viewed_at_idx" ON "lesson_activity"("user_id", "last_viewed_at" DESC);

-- CreateIndex
CREATE INDEX "lesson_activity_course_id_user_id_idx" ON "lesson_activity"("course_id", "user_id");

-- CreateIndex
CREATE INDEX "course_bookmarks_user_id_created_at_idx" ON "course_bookmarks"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "lesson_bookmarks_user_id_created_at_idx" ON "lesson_bookmarks"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "lesson_notes_lesson_id_user_id_idx" ON "lesson_notes"("lesson_id", "user_id");

-- CreateIndex
CREATE INDEX "lesson_notes_user_id_id_idx" ON "lesson_notes"("user_id", "id");

-- AddForeignKey
ALTER TABLE "lesson_activity" ADD CONSTRAINT "lesson_activity_lesson_id_org_id_course_id_fkey" FOREIGN KEY ("lesson_id", "org_id", "course_id") REFERENCES "lessons"("id", "org_id", "course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_activity" ADD CONSTRAINT "lesson_activity_org_id_course_id_user_id_fkey" FOREIGN KEY ("org_id", "course_id", "user_id") REFERENCES "enrollments"("org_id", "course_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_days" ADD CONSTRAINT "learning_days_org_id_user_id_fkey" FOREIGN KEY ("org_id", "user_id") REFERENCES "memberships"("org_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_bookmarks" ADD CONSTRAINT "course_bookmarks_course_id_org_id_fkey" FOREIGN KEY ("course_id", "org_id") REFERENCES "courses"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_bookmarks" ADD CONSTRAINT "course_bookmarks_org_id_user_id_fkey" FOREIGN KEY ("org_id", "user_id") REFERENCES "memberships"("org_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_bookmarks" ADD CONSTRAINT "lesson_bookmarks_lesson_id_org_id_course_id_fkey" FOREIGN KEY ("lesson_id", "org_id", "course_id") REFERENCES "lessons"("id", "org_id", "course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_bookmarks" ADD CONSTRAINT "lesson_bookmarks_org_id_user_id_fkey" FOREIGN KEY ("org_id", "user_id") REFERENCES "memberships"("org_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_notes" ADD CONSTRAINT "lesson_notes_lesson_id_org_id_course_id_fkey" FOREIGN KEY ("lesson_id", "org_id", "course_id") REFERENCES "lessons"("id", "org_id", "course_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_notes" ADD CONSTRAINT "lesson_notes_org_id_user_id_fkey" FOREIGN KEY ("org_id", "user_id") REFERENCES "memberships"("org_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===== Row-level security =====
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'lesson_activity', 'learning_days', 'course_bookmarks', 'lesson_bookmarks', 'lesson_notes'
  ] LOOP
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