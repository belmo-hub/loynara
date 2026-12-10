-- Guest first name (founder, 10 Dec 2026; Legal, 10 Dec): optional, given on the card after the first stamp, shown to the
-- guest and to this shop's staff, only while the shop's names are on. Additive: old code ignores the new columns.
-- Rollback: deploy the previous commit; the columns stay and keep the names given meanwhile.
ALTER TABLE "memberships" ADD COLUMN "first_name" varchar(40);--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "name_asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "name_text_version" varchar(32);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "guest_names_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "membership_first_name_valid" CHECK ("memberships"."first_name" IS NULL OR ("memberships"."first_name" = btrim("memberships"."first_name") AND char_length("memberships"."first_name") BETWEEN 1 AND 40));