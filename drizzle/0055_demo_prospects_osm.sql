CREATE TABLE "demo_prospect_imports" (
	"city" varchar(120) PRIMARY KEY NOT NULL,
	"status" varchar(10) NOT NULL,
	"requested_by" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"loaded_at" timestamp with time zone,
	"loaded_count" integer,
	"last_error" varchar(200)
);
--> statement-breakpoint
ALTER TABLE "demo_prospects" ADD COLUMN "website" text;--> statement-breakpoint
ALTER TABLE "demo_prospects" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "demo_prospects" ADD COLUMN "osm_id" text;--> statement-breakpoint
ALTER TABLE "demo_prospects" ADD COLUMN "source" varchar(10) DEFAULT 'manual' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "demo_prospects_osm_id_uq" ON "demo_prospects" USING btree ("osm_id");