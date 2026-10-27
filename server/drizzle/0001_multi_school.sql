-- Guard: existing users/vans/children have no school to be assigned to. This migration is for databases
-- that do not hold real data yet (dev / before the pilot). Otherwise create a school and fill school_id by hand first.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "users") OR EXISTS (SELECT 1 FROM "vans") OR EXISTS (SELECT 1 FROM "children") THEN
    RAISE EXCEPTION 'Migration 0001 (multi-school) needs empty users, vans and children tables';
  END IF;
END $$;--> statement-breakpoint
CREATE TYPE "public"."plan_status" AS ENUM('trial', 'active', 'suspended');--> statement-breakpoint
CREATE TYPE "public"."school_feature_key" AS ENUM('nfc', 'eta_notifications', 'both_parents');--> statement-breakpoint
CREATE TABLE "login_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"school_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"issued_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "login_codes_expiry_after_creation" CHECK ("login_codes"."expires_at" > "login_codes"."created_at"),
	CONSTRAINT "login_codes_failed_attempts_range" CHECK ("login_codes"."failed_attempts" >= 0),
	CONSTRAINT "login_codes_not_used_and_revoked" CHECK ("login_codes"."used_at" IS NULL OR "login_codes"."revoked_at" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "school_features" (
	"school_id" uuid NOT NULL,
	"feature" "school_feature_key" NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "school_features_pk" PRIMARY KEY("school_id","feature")
);
--> statement-breakpoint
CREATE TABLE "schools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"plan_status" "plan_status" DEFAULT 'trial' NOT NULL,
	"trial_ends_at" timestamp with time zone NOT NULL,
	"grace_days" integer DEFAULT 7 NOT NULL,
	"retention_days" integer DEFAULT 30 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schools_slug_unique" UNIQUE("slug"),
	CONSTRAINT "schools_slug_format" CHECK ("schools"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "schools_grace_days_range" CHECK ("schools"."grace_days" BETWEEN 0 AND 90),
	CONSTRAINT "schools_retention_days_range" CHECK ("schools"."retention_days" BETWEEN 1 AND 365)
);
--> statement-breakpoint
ALTER TABLE "vans" DROP CONSTRAINT "vans_plate_number_unique";--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."user_role";--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('parent', 'driver', 'school_admin', 'super_admin');--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DATA TYPE "public"."user_role" USING "role"::"public"."user_role";--> statement-breakpoint
ALTER TABLE "children" ADD COLUMN "school_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "school_id" uuid;--> statement-breakpoint
ALTER TABLE "vans" ADD COLUMN "school_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "login_codes" ADD CONSTRAINT "login_codes_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_codes" ADD CONSTRAINT "login_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_codes" ADD CONSTRAINT "login_codes_issued_by_users_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "school_features" ADD CONSTRAINT "school_features_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "login_codes_one_active_per_user" ON "login_codes" USING btree ("user_id") WHERE "login_codes"."used_at" IS NULL AND "login_codes"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "login_codes_school_idx" ON "login_codes" USING btree ("school_id");--> statement-breakpoint
ALTER TABLE "children" ADD CONSTRAINT "children_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vans" ADD CONSTRAINT "vans_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "children_school_idx" ON "children" USING btree ("school_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_id_school_uq" ON "users" USING btree ("id","school_id");--> statement-breakpoint
CREATE INDEX "users_school_idx" ON "users" USING btree ("school_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vans_school_plate_uq" ON "vans" USING btree ("school_id","plate_number");--> statement-breakpoint
CREATE UNIQUE INDEX "vans_id_school_uq" ON "vans" USING btree ("id","school_id");--> statement-breakpoint
CREATE INDEX "vans_school_idx" ON "vans" USING btree ("school_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_school_matches_role" CHECK (("users"."role" = 'super_admin') = ("users"."school_id" IS NULL));
--> statement-breakpoint
-- ===== Hand-written part (drizzle-kit cannot generate the rest of this file) =====
-- 1) Composite foreign keys: a link between two rows is only allowed inside one school.
--    "ON DELETE SET NULL (col)" clears only the link column and keeps school_id (PostgreSQL 15+).
ALTER TABLE "vans" ADD CONSTRAINT "vans_driver_same_school_fk" FOREIGN KEY ("driver_id","school_id") REFERENCES "public"."users"("id","school_id") ON DELETE SET NULL ("driver_id");--> statement-breakpoint
ALTER TABLE "children" ADD CONSTRAINT "children_parent_same_school_fk" FOREIGN KEY ("parent_id","school_id") REFERENCES "public"."users"("id","school_id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "children" ADD CONSTRAINT "children_van_same_school_fk" FOREIGN KEY ("van_id","school_id") REFERENCES "public"."vans"("id","school_id") ON DELETE SET NULL ("van_id");--> statement-breakpoint
ALTER TABLE "login_codes" ADD CONSTRAINT "login_codes_user_same_school_fk" FOREIGN KEY ("user_id","school_id") REFERENCES "public"."users"("id","school_id") ON DELETE CASCADE;--> statement-breakpoint
-- 2) Triggers for tables that inherit their school through other rows (trips, events).
CREATE FUNCTION "public"."trips_same_school"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "school_id" FROM "vans" WHERE "id" = NEW."van_id")
     IS DISTINCT FROM (SELECT "school_id" FROM "users" WHERE "id" = NEW."driver_id") THEN
    RAISE EXCEPTION 'trip van and driver belong to different schools'
      USING ERRCODE = '23514', CONSTRAINT = 'trips_driver_van_same_school';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "trips_same_school_trg" BEFORE INSERT OR UPDATE OF "van_id", "driver_id" ON "trips"
  FOR EACH ROW EXECUTE FUNCTION "public"."trips_same_school"();--> statement-breakpoint
CREATE FUNCTION "public"."events_same_school"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  trip_school uuid;
BEGIN
  SELECT v."school_id" INTO trip_school
    FROM "trips" t JOIN "vans" v ON v."id" = t."van_id" WHERE t."id" = NEW."trip_id";
  IF trip_school IS DISTINCT FROM (SELECT "school_id" FROM "children" WHERE "id" = NEW."child_id")
     OR trip_school IS DISTINCT FROM (SELECT "school_id" FROM "users" WHERE "id" = NEW."recorded_by") THEN
    RAISE EXCEPTION 'event trip, child and recorder belong to different schools'
      USING ERRCODE = '23514', CONSTRAINT = 'events_same_school';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "events_same_school_trg" BEFORE INSERT OR UPDATE OF "trip_id", "child_id", "recorded_by" ON "events"
  FOR EACH ROW EXECUTE FUNCTION "public"."events_same_school"();--> statement-breakpoint
-- 3) Row Level Security (second layer, D-012). The API must connect as role van_track_app (or SET ROLE to it)
--    and run `SELECT set_config('app.school_id', '<school uuid from the JWT>', true)` inside each transaction.
--    Without that setting the role sees no rows. The table owner / superuser (migrations, seed script,
--    super admin tools) bypasses RLS on purpose. Login (phone lookup before the school is known) must use a
--    privileged connection or a SECURITY DEFINER function; that is decided in the auth step.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'van_track_app') THEN
    CREATE ROLE "van_track_app" NOLOGIN;
  END IF;
END $$;--> statement-breakpoint
CREATE FUNCTION "public"."app_school_id"() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.school_id', true), '')::uuid $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA "public" TO "van_track_app";--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "public"."app_school_id"() TO "van_track_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "users", "vans", "children", "trips", "locations", "nfc_tags", "events", "device_tokens", "login_codes" TO "van_track_app";--> statement-breakpoint
GRANT USAGE, SELECT ON SEQUENCE "locations_id_seq" TO "van_track_app";--> statement-breakpoint
GRANT SELECT ON "schools", "school_features" TO "van_track_app";--> statement-breakpoint
ALTER TABLE "schools" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "school_features" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "vans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "children" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "login_codes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "trips" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "locations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "nfc_tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "device_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "schools_own_row" ON "schools" FOR SELECT USING ("id" = "public"."app_school_id"());--> statement-breakpoint
CREATE POLICY "school_features_own" ON "school_features" FOR SELECT USING ("school_id" = "public"."app_school_id"());--> statement-breakpoint
CREATE POLICY "users_same_school" ON "users" USING ("school_id" = "public"."app_school_id"()) WITH CHECK ("school_id" = "public"."app_school_id"());--> statement-breakpoint
CREATE POLICY "vans_same_school" ON "vans" USING ("school_id" = "public"."app_school_id"()) WITH CHECK ("school_id" = "public"."app_school_id"());--> statement-breakpoint
CREATE POLICY "children_same_school" ON "children" USING ("school_id" = "public"."app_school_id"()) WITH CHECK ("school_id" = "public"."app_school_id"());--> statement-breakpoint
CREATE POLICY "login_codes_same_school" ON "login_codes" USING ("school_id" = "public"."app_school_id"()) WITH CHECK ("school_id" = "public"."app_school_id"());--> statement-breakpoint
-- Tables without their own school_id: the sub-select is itself filtered by the parent table's policy.
CREATE POLICY "trips_same_school" ON "trips" USING (EXISTS (SELECT 1 FROM "vans" v WHERE v."id" = "trips"."van_id")) WITH CHECK (EXISTS (SELECT 1 FROM "vans" v WHERE v."id" = "trips"."van_id"));--> statement-breakpoint
CREATE POLICY "locations_same_school" ON "locations" USING (EXISTS (SELECT 1 FROM "trips" t WHERE t."id" = "locations"."trip_id")) WITH CHECK (EXISTS (SELECT 1 FROM "trips" t WHERE t."id" = "locations"."trip_id"));--> statement-breakpoint
CREATE POLICY "events_same_school" ON "events" USING (EXISTS (SELECT 1 FROM "trips" t WHERE t."id" = "events"."trip_id")) WITH CHECK (EXISTS (SELECT 1 FROM "trips" t WHERE t."id" = "events"."trip_id"));--> statement-breakpoint
CREATE POLICY "nfc_tags_same_school" ON "nfc_tags" USING (EXISTS (SELECT 1 FROM "children" c WHERE c."id" = "nfc_tags"."child_id")) WITH CHECK (EXISTS (SELECT 1 FROM "children" c WHERE c."id" = "nfc_tags"."child_id"));--> statement-breakpoint
CREATE POLICY "device_tokens_same_school" ON "device_tokens" USING (EXISTS (SELECT 1 FROM "users" u WHERE u."id" = "device_tokens"."user_id")) WITH CHECK (EXISTS (SELECT 1 FROM "users" u WHERE u."id" = "device_tokens"."user_id"));
