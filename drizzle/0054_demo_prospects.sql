CREATE TABLE "demo_places_usage" (
	"month" date PRIMARY KEY NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "demo_prospects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(180) NOT NULL,
	"city" varchar(120) NOT NULL,
	"template_id" varchar(20) DEFAULT 'other' NOT NULL,
	"template_source" varchar(10) DEFAULT 'default' NOT NULL,
	"google_place_id" text,
	"logo_data" text,
	"logo_source" varchar(10),
	"brand_color" varchar(7),
	"color_source" varchar(10),
	"reward_title" varchar(180),
	"reward_cost" integer,
	"visit_on" date,
	"fetch_status" varchar(12) DEFAULT 'pending' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "demo_prospects_name_city_uq" ON "demo_prospects" USING btree (lower("name"),lower("city"));--> statement-breakpoint
-- hand: deleting the operator's login removes the prospects he added.
ALTER TABLE "demo_prospects" ADD CONSTRAINT "demo_prospects_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
