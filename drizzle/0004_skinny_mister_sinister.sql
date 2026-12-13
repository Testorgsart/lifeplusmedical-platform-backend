CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"branch" "branch" NOT NULL,
	"kind" text NOT NULL,
	"filename" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"data" "bytea" NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_subject_kind" UNIQUE("subject_type","subject_id","kind")
);
--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "tenure" text DEFAULT '1_month' NOT NULL;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "machine" text;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "serial_no" text;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "remarks" text;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "bank_details_enc" "bytea";--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "bank_account_last4" text;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "returned_on" date;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "machine_condition" text;--> statement-breakpoint
ALTER TABLE "rentals" ADD COLUMN "return_remarks" text;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "machine" text;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "serial_no" text;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "remarks" text;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "last_service_on" date;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "next_service_on" date;--> statement-breakpoint
ALTER TABLE "sleep_studies" ADD COLUMN "equipment" text;--> statement-breakpoint
ALTER TABLE "sleep_studies" ADD COLUMN "remarks" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rentals" ADD CONSTRAINT "rentals_tenure" CHECK ("rentals"."tenure" in ('15_days','1_month'));
--> statement-breakpoint
-- Data updates (only touch rows still at their seeded defaults, never admin edits)
UPDATE "roles" SET "permissions" = array_append("permissions", 'returns:report') WHERE "name" IN ('Head / CXO','Branch head','Operations executive') AND NOT ('returns:report' = ANY("permissions"));
--> statement-breakpoint
UPDATE "sales" SET "next_service_on" = ("sold_on" + interval '6 months')::date WHERE "next_service_on" IS NULL;
--> statement-breakpoint
UPDATE "reminder_rules" SET "schedule" = '{"days":[-3,-2,-1]}'::jsonb WHERE "code" = 'RENTAL_END_CHECK' AND "schedule" = '{"days":[-6,-5,-4,-3,-2,-1]}'::jsonb;
--> statement-breakpoint
UPDATE "reminder_rules" SET "anchor" = 'nextServiceOn', "schedule" = '{"days":[0]}'::jsonb, "assignee" = 'lead_owner', "active" = true WHERE "code" = 'SALE_SERVICE_DUE' AND "anchor" = 'soldOn' AND "active" = false;
--> statement-breakpoint
UPDATE "message_templates" SET "body" = 'Hello {name}, as discussed, the quotation for {machine} is Rs {price}. Please reply if you have any questions.' WHERE "code" = 'quotation' AND "body" = 'Hello {name}, as discussed, here is our quotation. Please reply if you have any questions.';
