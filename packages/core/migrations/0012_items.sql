CREATE TABLE "core"."item_history" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"actor_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"changes" jsonb NOT NULL,
	CONSTRAINT "item_history_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "core"."item_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."item_link_kinds" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text,
	"name" text,
	"name_key" text,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_link_kinds_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "item_link_kinds_key_or_name" CHECK ("core"."item_link_kinds"."key" is not null or "core"."item_link_kinds"."name" is not null),
	CONSTRAINT "item_link_kinds_name_length" CHECK ("core"."item_link_kinds"."name" is null or char_length("core"."item_link_kinds"."name") between 1 and 100),
	CONSTRAINT "item_link_kinds_name_key" CHECK (("core"."item_link_kinds"."name" is null) = ("core"."item_link_kinds"."name_key" is null))
);
--> statement-breakpoint
ALTER TABLE "core"."item_link_kinds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."item_programmes" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"episode_numbering" text DEFAULT 'per_season' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_programmes_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "item_programmes_name_length" CHECK (char_length("core"."item_programmes"."name") between 1 and 200),
	CONSTRAINT "item_programmes_episode_numbering" CHECK ("core"."item_programmes"."episode_numbering" in ('per_season', 'across_seasons'))
);
--> statement-breakpoint
ALTER TABLE "core"."item_programmes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."item_types" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text,
	"name" text,
	"name_key" text,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_types_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "item_types_key_or_name" CHECK ("core"."item_types"."key" is not null or "core"."item_types"."name" is not null),
	CONSTRAINT "item_types_name_length" CHECK ("core"."item_types"."name" is null or char_length("core"."item_types"."name") between 1 and 100),
	CONSTRAINT "item_types_name_key" CHECK (("core"."item_types"."name" is null) = ("core"."item_types"."name_key" is null))
);
--> statement-breakpoint
ALTER TABLE "core"."item_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "core"."items" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"type_id" uuid,
	"programme_id" uuid,
	"season" integer,
	"episode" integer,
	"episode_scope" integer,
	"made_from_id" uuid,
	"made_from_kind_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"trashed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "items_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "items_title_length" CHECK (char_length("core"."items"."title") between 1 and 500),
	CONSTRAINT "items_season_range" CHECK ("core"."items"."season" is null or "core"."items"."season" between 0 and 9999),
	CONSTRAINT "items_episode_range" CHECK ("core"."items"."episode" is null or "core"."items"."episode" between 0 and 99999),
	CONSTRAINT "items_numbering" CHECK (("core"."items"."season" is null and "core"."items"."episode" is null) or ("core"."items"."programme_id" is not null and "core"."items"."made_from_id" is null)),
	CONSTRAINT "items_episode_scope" CHECK (("core"."items"."episode" is null) = ("core"."items"."episode_scope" is null)),
	CONSTRAINT "items_made_from_kind" CHECK (("core"."items"."made_from_id" is null) = ("core"."items"."made_from_kind_id" is null)),
	CONSTRAINT "items_made_from_self" CHECK ("core"."items"."made_from_id" is null or "core"."items"."made_from_id" <> "core"."items"."id"),
	CONSTRAINT "items_version" CHECK ("core"."items"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "core"."items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."item_history" ADD CONSTRAINT "item_history_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."item_history" ADD CONSTRAINT "item_history_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."item_history" ADD CONSTRAINT "item_history_item_fk" FOREIGN KEY ("org_id","item_id") REFERENCES "core"."items"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."item_link_kinds" ADD CONSTRAINT "item_link_kinds_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."item_programmes" ADD CONSTRAINT "item_programmes_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."item_types" ADD CONSTRAINT "item_types_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."items" ADD CONSTRAINT "items_org_id_organization_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "core"."organization"("org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."items" ADD CONSTRAINT "items_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."items" ADD CONSTRAINT "items_type_fk" FOREIGN KEY ("org_id","type_id") REFERENCES "core"."item_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."items" ADD CONSTRAINT "items_programme_fk" FOREIGN KEY ("org_id","programme_id") REFERENCES "core"."item_programmes"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."items" ADD CONSTRAINT "items_made_from_kind_fk" FOREIGN KEY ("org_id","made_from_kind_id") REFERENCES "core"."item_link_kinds"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_history_item_idx" ON "core"."item_history" USING btree ("org_id","item_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "item_link_kinds_key_unique" ON "core"."item_link_kinds" USING btree ("org_id","key") WHERE "core"."item_link_kinds"."key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "item_link_kinds_name_unique" ON "core"."item_link_kinds" USING btree ("org_id","name_key") WHERE "core"."item_link_kinds"."name_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "item_programmes_name_unique" ON "core"."item_programmes" USING btree ("org_id","name_key");--> statement-breakpoint
CREATE UNIQUE INDEX "item_types_key_unique" ON "core"."item_types" USING btree ("org_id","key") WHERE "core"."item_types"."key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "item_types_name_unique" ON "core"."item_types" USING btree ("org_id","name_key") WHERE "core"."item_types"."name_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "items_episode_unique" ON "core"."items" USING btree ("org_id","programme_id","episode_scope","episode") WHERE "core"."items"."episode" is not null and "core"."items"."trashed_at" is null;--> statement-breakpoint
CREATE INDEX "items_updated_idx" ON "core"."items" USING btree ("org_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "items_made_from_idx" ON "core"."items" USING btree ("org_id","made_from_id");--> statement-breakpoint
CREATE INDEX "items_programme_idx" ON "core"."items" USING btree ("org_id","programme_id","season");--> statement-breakpoint
CREATE INDEX "items_trashed_idx" ON "core"."items" USING btree ("trashed_at") WHERE "core"."items"."trashed_at" is not null;--> statement-breakpoint
CREATE POLICY "item_history_current" ON "core"."item_history" AS PERMISSIVE FOR ALL TO public USING ("core"."item_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."item_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "item_link_kinds_current" ON "core"."item_link_kinds" AS PERMISSIVE FOR ALL TO public USING ("core"."item_link_kinds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."item_link_kinds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "item_programmes_current" ON "core"."item_programmes" AS PERMISSIVE FOR ALL TO public USING ("core"."item_programmes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."item_programmes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "item_types_current" ON "core"."item_types" AS PERMISSIVE FOR ALL TO public USING ("core"."item_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."item_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "items_current" ON "core"."items" AS PERMISSIVE FOR ALL TO public USING ("core"."items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("core"."items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "items_trash_sweep" ON "core"."items" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.items_trash_sweep', true) = 'on' and "core"."items"."trashed_at" is not null);