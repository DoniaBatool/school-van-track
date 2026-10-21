CREATE TYPE "public"."device_platform" AS ENUM('android', 'ios');--> statement-breakpoint
CREATE TYPE "public"."event_source" AS ENUM('nfc', 'manual');--> statement-breakpoint
CREATE TYPE "public"."event_type" AS ENUM('boarded', 'alighted');--> statement-breakpoint
CREATE TYPE "public"."trip_status" AS ENUM('active', 'completed', 'timed_out');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('parent', 'driver', 'admin');--> statement-breakpoint
CREATE TABLE "children" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"parent_id" uuid NOT NULL,
	"van_id" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"platform" "device_platform" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_tokens_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trip_id" uuid NOT NULL,
	"child_id" uuid NOT NULL,
	"type" "event_type" NOT NULL,
	"source" "event_source" NOT NULL,
	"nfc_tag_id" uuid,
	"recorded_by" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_nfc_requires_tag" CHECK ("events"."source" = 'manual' OR "events"."nfc_tag_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "locations" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"trip_id" uuid NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"accuracy_m" real,
	"speed_mps" real,
	"heading_deg" real,
	"recorded_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "locations_lat_range" CHECK ("locations"."lat" BETWEEN -90 AND 90),
	CONSTRAINT "locations_lng_range" CHECK ("locations"."lng" BETWEEN -180 AND 180),
	CONSTRAINT "locations_accuracy_range" CHECK ("locations"."accuracy_m" IS NULL OR "locations"."accuracy_m" >= 0),
	CONSTRAINT "locations_speed_range" CHECK ("locations"."speed_mps" IS NULL OR "locations"."speed_mps" >= 0),
	CONSTRAINT "locations_heading_range" CHECK ("locations"."heading_deg" IS NULL OR "locations"."heading_deg" BETWEEN 0 AND 360)
);
--> statement-breakpoint
CREATE TABLE "nfc_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"uid" text NOT NULL,
	"child_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deactivated_at" timestamp with time zone,
	CONSTRAINT "nfc_tags_uid_format" CHECK ("nfc_tags"."uid" ~ '^[0-9A-F]{8,20}$')
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"van_id" uuid NOT NULL,
	"driver_id" uuid NOT NULL,
	"status" "trip_status" DEFAULT 'active' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "trips_status_ended_at" CHECK (("trips"."status" = 'active' AND "trips"."ended_at" IS NULL) OR ("trips"."status" <> 'active' AND "trips"."ended_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"name" text NOT NULL,
	"role" "user_role" NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_phone_unique" UNIQUE("phone"),
	CONSTRAINT "users_phone_e164" CHECK ("users"."phone" ~ '^\+[1-9][0-9]{7,14}$')
);
--> statement-breakpoint
CREATE TABLE "vans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"plate_number" text NOT NULL,
	"driver_id" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vans_plate_number_unique" UNIQUE("plate_number"),
	CONSTRAINT "vans_driver_id_unique" UNIQUE("driver_id")
);
--> statement-breakpoint
ALTER TABLE "children" ADD CONSTRAINT "children_parent_id_users_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "children" ADD CONSTRAINT "children_van_id_vans_id_fk" FOREIGN KEY ("van_id") REFERENCES "public"."vans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_child_id_children_id_fk" FOREIGN KEY ("child_id") REFERENCES "public"."children"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_nfc_tag_id_nfc_tags_id_fk" FOREIGN KEY ("nfc_tag_id") REFERENCES "public"."nfc_tags"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nfc_tags" ADD CONSTRAINT "nfc_tags_child_id_children_id_fk" FOREIGN KEY ("child_id") REFERENCES "public"."children"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_van_id_vans_id_fk" FOREIGN KEY ("van_id") REFERENCES "public"."vans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vans" ADD CONSTRAINT "vans_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "children_parent_idx" ON "children" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "children_van_idx" ON "children" USING btree ("van_id");--> statement-breakpoint
CREATE INDEX "device_tokens_user_idx" ON "device_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "events_trip_child_idx" ON "events" USING btree ("trip_id","child_id","occurred_at");--> statement-breakpoint
CREATE INDEX "events_child_idx" ON "events" USING btree ("child_id");--> statement-breakpoint
CREATE UNIQUE INDEX "locations_trip_recorded_at_uq" ON "locations" USING btree ("trip_id","recorded_at");--> statement-breakpoint
CREATE INDEX "locations_received_at_idx" ON "locations" USING btree ("received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "nfc_tags_active_uid_uq" ON "nfc_tags" USING btree ("uid") WHERE "nfc_tags"."is_active";--> statement-breakpoint
CREATE INDEX "nfc_tags_child_idx" ON "nfc_tags" USING btree ("child_id");--> statement-breakpoint
CREATE UNIQUE INDEX "trips_one_active_per_van" ON "trips" USING btree ("van_id") WHERE "trips"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "trips_one_active_per_driver" ON "trips" USING btree ("driver_id") WHERE "trips"."status" = 'active';--> statement-breakpoint
CREATE INDEX "trips_van_started_idx" ON "trips" USING btree ("van_id","started_at");