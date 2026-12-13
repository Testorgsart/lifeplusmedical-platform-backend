ALTER TABLE "rentals" ADD COLUMN "accessories" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "sleep_studies" ADD COLUMN "age" integer;--> statement-breakpoint
ALTER TABLE "sleep_studies" ADD COLUMN "weight_kg" integer;--> statement-breakpoint
ALTER TABLE "sleep_studies" ADD COLUMN "height" text;--> statement-breakpoint
ALTER TABLE "sleep_studies" ADD CONSTRAINT "sleep_studies_vitals" CHECK (("sleep_studies"."age" is null or "sleep_studies"."age" between 0 and 120) and ("sleep_studies"."weight_kg" is null or "sleep_studies"."weight_kg" between 1 and 400));