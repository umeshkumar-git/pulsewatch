
-- Add optional descriptions to existing status pages.
ALTER TABLE "status_pages"
ADD COLUMN "description" TEXT;
