-- CreateEnum
CREATE TYPE "live_poll_status" AS ENUM ('OPEN', 'CLOSED');

-- AlterTable
ALTER TABLE "live_sessions" ADD COLUMN     "chat_enabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "live_polls" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "created_by_id" UUID,
    "question" TEXT NOT NULL,
    "options" TEXT[],
    "status" "live_poll_status" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "live_polls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_poll_votes" (
    "org_id" UUID NOT NULL,
    "poll_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "option_index" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_poll_votes_pkey" PRIMARY KEY ("poll_id","user_id")
);

-- CreateIndex
CREATE INDEX "live_polls_session_id_created_at_idx" ON "live_polls"("session_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "live_polls_id_org_id_key" ON "live_polls"("id", "org_id");

-- AddForeignKey
ALTER TABLE "live_polls" ADD CONSTRAINT "live_polls_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_polls" ADD CONSTRAINT "live_polls_session_id_org_id_fkey" FOREIGN KEY ("session_id", "org_id") REFERENCES "live_sessions"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_poll_votes" ADD CONSTRAINT "live_poll_votes_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_poll_votes" ADD CONSTRAINT "live_poll_votes_poll_id_org_id_fkey" FOREIGN KEY ("poll_id", "org_id") REFERENCES "live_polls"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_poll_votes" ADD CONSTRAINT "live_poll_votes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===== Row-level security =====
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['live_polls', 'live_poll_votes'] LOOP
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