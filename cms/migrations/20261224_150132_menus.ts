import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_menus_items_children_subitems_type" AS ENUM('page', 'path', 'url', 'heading');
  CREATE TYPE "public"."enum_menus_items_children_type" AS ENUM('page', 'path', 'url', 'heading');
  CREATE TYPE "public"."enum_menus_items_type" AS ENUM('page', 'path', 'url', 'heading');
  CREATE TYPE "public"."enum_menus_location" AS ENUM('header', 'footer-primary', 'footer-secondary');
  CREATE TYPE "public"."enum_menus_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__menus_v_version_items_children_subitems_type" AS ENUM('page', 'path', 'url', 'heading');
  CREATE TYPE "public"."enum__menus_v_version_items_children_type" AS ENUM('page', 'path', 'url', 'heading');
  CREATE TYPE "public"."enum__menus_v_version_items_type" AS ENUM('page', 'path', 'url', 'heading');
  CREATE TYPE "public"."enum__menus_v_version_location" AS ENUM('header', 'footer-primary', 'footer-secondary');
  CREATE TYPE "public"."enum__menus_v_version_status" AS ENUM('draft', 'published');
  CREATE TABLE "menus_items_children_subitems" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"label" varchar,
  	"type" "enum_menus_items_children_subitems_type" DEFAULT 'page',
  	"page_id" integer,
  	"path" varchar,
  	"url" varchar
  );
  
  CREATE TABLE "menus_items_children" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"label" varchar,
  	"type" "enum_menus_items_children_type" DEFAULT 'page',
  	"page_id" integer,
  	"path" varchar,
  	"url" varchar
  );
  
  CREATE TABLE "menus_items" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"label" varchar,
  	"type" "enum_menus_items_type" DEFAULT 'page',
  	"page_id" integer,
  	"path" varchar,
  	"url" varchar
  );
  
  CREATE TABLE "menus" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"location" "enum_menus_location",
  	"wp_id" numeric,
  	"wp_guid" varchar,
  	"wp_status" varchar,
  	"wp_password_protected" boolean,
  	"wp_review_flags" jsonb,
  	"wp_content_hash" varchar,
  	"wp_applied_hash" varchar,
  	"wp_import_run" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_menus_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_menus_v_version_items_children_subitems" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"label" varchar,
  	"type" "enum__menus_v_version_items_children_subitems_type" DEFAULT 'page',
  	"page_id" integer,
  	"path" varchar,
  	"url" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "_menus_v_version_items_children" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"label" varchar,
  	"type" "enum__menus_v_version_items_children_type" DEFAULT 'page',
  	"page_id" integer,
  	"path" varchar,
  	"url" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "_menus_v_version_items" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"label" varchar,
  	"type" "enum__menus_v_version_items_type" DEFAULT 'page',
  	"page_id" integer,
  	"path" varchar,
  	"url" varchar,
  	"_uuid" varchar
  );
  
  CREATE TABLE "_menus_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"parent_id" integer,
  	"version_name" varchar,
  	"version_location" "enum__menus_v_version_location",
  	"version_wp_id" numeric,
  	"version_wp_guid" varchar,
  	"version_wp_status" varchar,
  	"version_wp_password_protected" boolean,
  	"version_wp_review_flags" jsonb,
  	"version_wp_content_hash" varchar,
  	"version_wp_applied_hash" varchar,
  	"version_wp_import_run" varchar,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__menus_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "menus_id" integer;
  ALTER TABLE "menus_items_children_subitems" ADD CONSTRAINT "menus_items_children_subitems_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "menus_items_children_subitems" ADD CONSTRAINT "menus_items_children_subitems_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."menus_items_children"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "menus_items_children" ADD CONSTRAINT "menus_items_children_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "menus_items_children" ADD CONSTRAINT "menus_items_children_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."menus_items"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "menus_items" ADD CONSTRAINT "menus_items_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "menus_items" ADD CONSTRAINT "menus_items_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."menus"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_menus_v_version_items_children_subitems" ADD CONSTRAINT "_menus_v_version_items_children_subitems_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_menus_v_version_items_children_subitems" ADD CONSTRAINT "_menus_v_version_items_children_subitems_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_menus_v_version_items_children"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_menus_v_version_items_children" ADD CONSTRAINT "_menus_v_version_items_children_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_menus_v_version_items_children" ADD CONSTRAINT "_menus_v_version_items_children_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_menus_v_version_items"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_menus_v_version_items" ADD CONSTRAINT "_menus_v_version_items_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_menus_v_version_items" ADD CONSTRAINT "_menus_v_version_items_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_menus_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_menus_v" ADD CONSTRAINT "_menus_v_parent_id_menus_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."menus"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "menus_items_children_subitems_order_idx" ON "menus_items_children_subitems" USING btree ("_order");
  CREATE INDEX "menus_items_children_subitems_parent_id_idx" ON "menus_items_children_subitems" USING btree ("_parent_id");
  CREATE INDEX "menus_items_children_subitems_page_idx" ON "menus_items_children_subitems" USING btree ("page_id");
  CREATE INDEX "menus_items_children_order_idx" ON "menus_items_children" USING btree ("_order");
  CREATE INDEX "menus_items_children_parent_id_idx" ON "menus_items_children" USING btree ("_parent_id");
  CREATE INDEX "menus_items_children_page_idx" ON "menus_items_children" USING btree ("page_id");
  CREATE INDEX "menus_items_order_idx" ON "menus_items" USING btree ("_order");
  CREATE INDEX "menus_items_parent_id_idx" ON "menus_items" USING btree ("_parent_id");
  CREATE INDEX "menus_items_page_idx" ON "menus_items" USING btree ("page_id");
  CREATE UNIQUE INDEX "menus_location_idx" ON "menus" USING btree ("location");
  CREATE UNIQUE INDEX "menus_wp_id_idx" ON "menus" USING btree ("wp_id");
  CREATE INDEX "menus_wp_import_run_idx" ON "menus" USING btree ("wp_import_run");
  CREATE INDEX "menus_updated_at_idx" ON "menus" USING btree ("updated_at");
  CREATE INDEX "menus_created_at_idx" ON "menus" USING btree ("created_at");
  CREATE INDEX "menus__status_idx" ON "menus" USING btree ("_status");
  CREATE INDEX "_menus_v_version_items_children_subitems_order_idx" ON "_menus_v_version_items_children_subitems" USING btree ("_order");
  CREATE INDEX "_menus_v_version_items_children_subitems_parent_id_idx" ON "_menus_v_version_items_children_subitems" USING btree ("_parent_id");
  CREATE INDEX "_menus_v_version_items_children_subitems_page_idx" ON "_menus_v_version_items_children_subitems" USING btree ("page_id");
  CREATE INDEX "_menus_v_version_items_children_order_idx" ON "_menus_v_version_items_children" USING btree ("_order");
  CREATE INDEX "_menus_v_version_items_children_parent_id_idx" ON "_menus_v_version_items_children" USING btree ("_parent_id");
  CREATE INDEX "_menus_v_version_items_children_page_idx" ON "_menus_v_version_items_children" USING btree ("page_id");
  CREATE INDEX "_menus_v_version_items_order_idx" ON "_menus_v_version_items" USING btree ("_order");
  CREATE INDEX "_menus_v_version_items_parent_id_idx" ON "_menus_v_version_items" USING btree ("_parent_id");
  CREATE INDEX "_menus_v_version_items_page_idx" ON "_menus_v_version_items" USING btree ("page_id");
  CREATE INDEX "_menus_v_parent_idx" ON "_menus_v" USING btree ("parent_id");
  CREATE INDEX "_menus_v_version_version_location_idx" ON "_menus_v" USING btree ("version_location");
  CREATE INDEX "_menus_v_version_version_wp_id_idx" ON "_menus_v" USING btree ("version_wp_id");
  CREATE INDEX "_menus_v_version_version_wp_import_run_idx" ON "_menus_v" USING btree ("version_wp_import_run");
  CREATE INDEX "_menus_v_version_version_updated_at_idx" ON "_menus_v" USING btree ("version_updated_at");
  CREATE INDEX "_menus_v_version_version_created_at_idx" ON "_menus_v" USING btree ("version_created_at");
  CREATE INDEX "_menus_v_version_version__status_idx" ON "_menus_v" USING btree ("version__status");
  CREATE INDEX "_menus_v_created_at_idx" ON "_menus_v" USING btree ("created_at");
  CREATE INDEX "_menus_v_updated_at_idx" ON "_menus_v" USING btree ("updated_at");
  CREATE INDEX "_menus_v_latest_idx" ON "_menus_v" USING btree ("latest");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_menus_fk" FOREIGN KEY ("menus_id") REFERENCES "public"."menus"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_menus_id_idx" ON "payload_locked_documents_rels" USING btree ("menus_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "menus_items_children_subitems" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "menus_items_children" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "menus_items" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "menus" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_menus_v_version_items_children_subitems" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_menus_v_version_items_children" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_menus_v_version_items" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_menus_v" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "menus_items_children_subitems" CASCADE;
  DROP TABLE "menus_items_children" CASCADE;
  DROP TABLE "menus_items" CASCADE;
  DROP TABLE "menus" CASCADE;
  DROP TABLE "_menus_v_version_items_children_subitems" CASCADE;
  DROP TABLE "_menus_v_version_items_children" CASCADE;
  DROP TABLE "_menus_v_version_items" CASCADE;
  DROP TABLE "_menus_v" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_menus_fk";
  
  DROP INDEX IF EXISTS "payload_locked_documents_rels_menus_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "menus_id";
  DROP TYPE "public"."enum_menus_items_children_subitems_type";
  DROP TYPE "public"."enum_menus_items_children_type";
  DROP TYPE "public"."enum_menus_items_type";
  DROP TYPE "public"."enum_menus_location";
  DROP TYPE "public"."enum_menus_status";
  DROP TYPE "public"."enum__menus_v_version_items_children_subitems_type";
  DROP TYPE "public"."enum__menus_v_version_items_children_type";
  DROP TYPE "public"."enum__menus_v_version_items_type";
  DROP TYPE "public"."enum__menus_v_version_location";
  DROP TYPE "public"."enum__menus_v_version_status";`)
}
