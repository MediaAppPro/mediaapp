-- The organization's time zone and default language (#105, "Organization
-- settings"). Every existing organization gets `UTC` and `en` from the
-- column defaults, as a new one does.
ALTER TABLE "core"."organization" ADD COLUMN "time_zone" text DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."organization" ADD COLUMN "default_language" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."organization" ADD CONSTRAINT "organization_time_zone" CHECK (char_length("core"."organization"."time_zone") between 1 and 64);--> statement-breakpoint
ALTER TABLE "core"."organization" ADD CONSTRAINT "organization_default_language" CHECK ("core"."organization"."default_language" in ('en', 'ar'));