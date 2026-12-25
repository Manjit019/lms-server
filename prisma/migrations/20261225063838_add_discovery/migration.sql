-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "featured_at" TIMESTAMP(3),
ADD COLUMN     "rating_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "rating_sum" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "lessons" ADD COLUMN     "is_preview" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "course_reviews" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "title" TEXT,
    "body" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "course_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "course_reviews_course_id_id_idx" ON "course_reviews"("course_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "course_reviews_course_id_user_id_key" ON "course_reviews"("course_id", "user_id");

-- AddForeignKey
ALTER TABLE "course_reviews" ADD CONSTRAINT "course_reviews_course_id_org_id_fkey" FOREIGN KEY ("course_id", "org_id") REFERENCES "courses"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_reviews" ADD CONSTRAINT "course_reviews_org_id_user_id_fkey" FOREIGN KEY ("org_id", "user_id") REFERENCES "memberships"("org_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===== Full-text search over courses =====
-- One immutable function builds the weighted search document, so the index and the
-- queries use exactly the same expression.
CREATE FUNCTION course_search_vector(
  title text, tags text[], keywords text[], summary text, description text
) RETURNS tsvector LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT setweight(to_tsvector('simple', coalesce(title, '')), 'A')
      || setweight(to_tsvector('simple',
           coalesce(array_to_string(tags, ' '), '') || ' ' || coalesce(array_to_string(keywords, ' '), '')), 'B')
      || setweight(to_tsvector('simple', coalesce(summary, '')), 'C')
      || setweight(to_tsvector('simple', coalesce(description, '')), 'D')
$$;

CREATE INDEX courses_search_idx ON courses
  USING GIN (course_search_vector(title, tags, keywords, summary, description));

CREATE INDEX courses_published_idx ON courses (org_id, published_at DESC)
  WHERE status = 'PUBLISHED';

-- ===== Row-level security =====
ALTER TABLE course_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON course_reviews
  USING (org_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.current_org', true), '')::uuid);