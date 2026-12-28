-- CreateEnum
CREATE TYPE "certificate_status" AS ENUM ('ISSUED', 'REVOKED');

-- CreateTable
CREATE TABLE "certificate_templates" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "heading" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "signatory_name" TEXT,
    "signatory_title" TEXT,
    "accent_color" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "certificate_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_certificate_configs" (
    "org_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "auto_issue" BOOLEAN NOT NULL DEFAULT true,
    "valid_for_months" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "course_certificate_configs_pkey" PRIMARY KEY ("course_id")
);

-- CreateTable
CREATE TABLE "certificates" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "user_id" UUID,
    "template_id" UUID,
    "verification_id" TEXT NOT NULL,
    "status" "certificate_status" NOT NULL DEFAULT 'ISSUED',
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),
    "issued_by_id" UUID,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_id" UUID,
    "revoke_reason" TEXT,
    "snapshot" JSONB NOT NULL,
    "pdf_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "certificates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "certificate_lookups" (
    "verification_id" TEXT NOT NULL,
    "org_id" UUID NOT NULL,
    "certificate_id" UUID NOT NULL,

    CONSTRAINT "certificate_lookups_pkey" PRIMARY KEY ("verification_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "certificate_templates_id_org_id_key" ON "certificate_templates"("id", "org_id");

-- CreateIndex
CREATE UNIQUE INDEX "certificate_templates_org_id_name_key" ON "certificate_templates"("org_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_verification_id_key" ON "certificates"("verification_id");

-- CreateIndex
CREATE INDEX "certificates_org_id_course_id_issued_at_idx" ON "certificates"("org_id", "course_id", "issued_at" DESC);

-- CreateIndex
CREATE INDEX "certificates_user_id_idx" ON "certificates"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_id_org_id_key" ON "certificates"("id", "org_id");

-- CreateIndex
CREATE UNIQUE INDEX "certificate_lookups_certificate_id_key" ON "certificate_lookups"("certificate_id");

-- AddForeignKey
ALTER TABLE "certificate_templates" ADD CONSTRAINT "certificate_templates_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_certificate_configs" ADD CONSTRAINT "course_certificate_configs_course_id_org_id_fkey" FOREIGN KEY ("course_id", "org_id") REFERENCES "courses"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_certificate_configs" ADD CONSTRAINT "course_certificate_configs_template_id_org_id_fkey" FOREIGN KEY ("template_id", "org_id") REFERENCES "certificate_templates"("id", "org_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificate_lookups" ADD CONSTRAINT "certificate_lookups_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One valid certificate per learner per course. Revoked ones don't count, so a new one can be issued.
CREATE UNIQUE INDEX certificates_one_valid_idx ON certificates (course_id, user_id)
  WHERE status = 'ISSUED';

-- ===== Row-level security (the lookup table is deliberately left out) =====
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['certificate_templates', 'course_certificate_configs', 'certificates'] LOOP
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