-- CreateEnum
CREATE TYPE "group_kind" AS ENUM ('DEPARTMENT', 'TEAM', 'CLASS');

-- CreateEnum
CREATE TYPE "announcement_audience" AS ENUM ('ALL', 'TARGETED');

-- CreateTable
CREATE TABLE "groups" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "kind" "group_kind" NOT NULL DEFAULT 'TEAM',
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_members" (
    "org_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "group_members_pkey" PRIMARY KEY ("group_id","user_id")
);

-- CreateTable
CREATE TABLE "announcements" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "author_id" UUID,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "audience" "announcement_audience" NOT NULL DEFAULT 'ALL',
    "urgent" BOOLEAN NOT NULL DEFAULT false,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "published_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "announcement_courses" (
    "org_id" UUID NOT NULL,
    "announcement_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,

    CONSTRAINT "announcement_courses_pkey" PRIMARY KEY ("announcement_id","course_id")
);

-- CreateTable
CREATE TABLE "announcement_groups" (
    "org_id" UUID NOT NULL,
    "announcement_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,

    CONSTRAINT "announcement_groups_pkey" PRIMARY KEY ("announcement_id","group_id")
);

-- CreateTable
CREATE TABLE "announcement_reads" (
    "org_id" UUID NOT NULL,
    "announcement_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "read_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "announcement_reads_pkey" PRIMARY KEY ("announcement_id","user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "groups_id_org_id_key" ON "groups"("id", "org_id");

-- CreateIndex
CREATE UNIQUE INDEX "groups_org_id_slug_key" ON "groups"("org_id", "slug");

-- CreateIndex
CREATE INDEX "group_members_user_id_idx" ON "group_members"("user_id");

-- CreateIndex
CREATE INDEX "announcements_org_id_published_at_idx" ON "announcements"("org_id", "published_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "announcements_id_org_id_key" ON "announcements"("id", "org_id");

-- CreateIndex
CREATE INDEX "announcement_courses_course_id_idx" ON "announcement_courses"("course_id");

-- CreateIndex
CREATE INDEX "announcement_groups_group_id_idx" ON "announcement_groups"("group_id");

-- CreateIndex
CREATE INDEX "announcement_reads_user_id_idx" ON "announcement_reads"("user_id");

-- AddForeignKey
ALTER TABLE "groups" ADD CONSTRAINT "groups_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_org_id_fkey" FOREIGN KEY ("group_id", "org_id") REFERENCES "groups"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_org_id_user_id_fkey" FOREIGN KEY ("org_id", "user_id") REFERENCES "memberships"("org_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_courses" ADD CONSTRAINT "announcement_courses_announcement_id_org_id_fkey" FOREIGN KEY ("announcement_id", "org_id") REFERENCES "announcements"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_courses" ADD CONSTRAINT "announcement_courses_course_id_org_id_fkey" FOREIGN KEY ("course_id", "org_id") REFERENCES "courses"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_groups" ADD CONSTRAINT "announcement_groups_announcement_id_org_id_fkey" FOREIGN KEY ("announcement_id", "org_id") REFERENCES "announcements"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_groups" ADD CONSTRAINT "announcement_groups_group_id_org_id_fkey" FOREIGN KEY ("group_id", "org_id") REFERENCES "groups"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_reads" ADD CONSTRAINT "announcement_reads_announcement_id_org_id_fkey" FOREIGN KEY ("announcement_id", "org_id") REFERENCES "announcements"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_reads" ADD CONSTRAINT "announcement_reads_org_id_user_id_fkey" FOREIGN KEY ("org_id", "user_id") REFERENCES "memberships"("org_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===== Row-level security =====
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'groups', 'group_members', 'announcements',
    'announcement_courses', 'announcement_groups', 'announcement_reads'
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