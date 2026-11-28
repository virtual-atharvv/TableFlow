-- TableFlow 0001_init baseline migration
-- Extensions
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- =============================================================================
-- 6.1 Core Organisation
-- =============================================================================

CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "plan" TEXT NOT NULL DEFAULT 'standard',
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "venues" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "default_locale" TEXT NOT NULL DEFAULT 'en',
    "supported_locales" TEXT[] NOT NULL DEFAULT ARRAY['en']::TEXT[],
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "country" CHAR(2) NOT NULL DEFAULT 'IN',
    "address" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "geofence_radius_m" INTEGER,
    "custom_domain" TEXT,
    "logo_media_id" UUID,
    "brand_theme" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "tax_ids" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "receipt_footer" TEXT,
    "google_place_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "venues_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "venues_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "venues_slug_key" ON "venues"("slug");
CREATE UNIQUE INDEX "venues_custom_domain_key" ON "venues"("custom_domain");
CREATE INDEX "venues_tenant_id_idx" ON "venues"("tenant_id");

CREATE TABLE "venue_settings" (
    "venue_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "features" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "order_mode" TEXT NOT NULL DEFAULT 'staff_confirm',
    "session_join_mode" TEXT NOT NULL DEFAULT 'open',
    "max_open_orders_per_session" INTEGER NOT NULL DEFAULT 10,
    "order_cooldown_s" INTEGER NOT NULL DEFAULT 15,
    "service_charge_bps" INTEGER NOT NULL DEFAULT 0,
    "tip_presets_bps" INTEGER[] NOT NULL DEFAULT ARRAY[500, 1000, 1500]::INTEGER[],
    "tip_default_bps" INTEGER NOT NULL DEFAULT 0,
    "tax_mode" TEXT NOT NULL DEFAULT 'exclusive',
    "rounding" TEXT NOT NULL DEFAULT 'none',
    "wifi_gate" TEXT NOT NULL DEFAULT 'after_first_order',
    "idle_session_minutes" INTEGER NOT NULL DEFAULT 180,
    "kds_thresholds" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "payment_methods_enabled" TEXT[] NOT NULL DEFAULT ARRAY['card', 'cash']::TEXT[],
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "venue_settings_pkey" PRIMARY KEY ("venue_id"),
    CONSTRAINT "venue_settings_venue_id_fkey" FOREIGN KEY ("venue_id") REFERENCES "venues"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "venue_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "venue_settings_tenant_id_idx" ON "venue_settings"("tenant_id");

CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" CITEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "totp_secret_enc" TEXT,
    "totp_enabled" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

CREATE TABLE "memberships" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID,
    "role" TEXT NOT NULL,
    "pin_hash" TEXT,
    "section_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "memberships_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "memberships_role_check" CHECK ("role" IN ('owner', 'manager', 'waiter', 'kitchen', 'cashier'))
);
CREATE UNIQUE INDEX "memberships_user_id_tenant_id_venue_id_key" ON "memberships"("user_id", "tenant_id", "venue_id");
CREATE INDEX "memberships_tenant_id_idx" ON "memberships"("tenant_id");
CREATE INDEX "memberships_user_id_idx" ON "memberships"("user_id");

CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "replaced_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "refresh_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");
CREATE INDEX "refresh_tokens_tenant_id_idx" ON "refresh_tokens"("tenant_id");
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

CREATE TABLE "devices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "station_id" UUID,
    "token_hash" TEXT NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "devices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "devices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "devices_kind_check" CHECK ("kind" IN ('staff_tablet', 'kds', 'cashier'))
);
CREATE UNIQUE INDEX "devices_token_hash_key" ON "devices"("token_hash");
CREATE INDEX "devices_tenant_id_idx" ON "devices"("tenant_id");
CREATE INDEX "devices_venue_id_idx" ON "devices"("venue_id");

CREATE TABLE "sections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sections_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "sections_tenant_id_idx" ON "sections"("tenant_id");
CREATE INDEX "sections_venue_id_idx" ON "sections"("venue_id");

CREATE TABLE "floors" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "layout" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "floors_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "floors_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "floors_tenant_id_idx" ON "floors"("tenant_id");
CREATE INDEX "floors_venue_id_idx" ON "floors"("venue_id");

CREATE TABLE "tables" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "floor_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "seats" INTEGER NOT NULL DEFAULT 4,
    "shape" TEXT NOT NULL DEFAULT 'rect',
    "x" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "y" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "w" DOUBLE PRECISION NOT NULL DEFAULT 80,
    "h" DOUBLE PRECISION NOT NULL DEFAULT 80,
    "rotation" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "section_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'free',
    "merged_into_table_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tables_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tables_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tables_status_check" CHECK ("status" IN ('free', 'occupied', 'needs_help', 'paying', 'dirty', 'blocked'))
);
CREATE UNIQUE INDEX "tables_venue_id_code_key" ON "tables"("venue_id", "code");
CREATE INDEX "tables_tenant_id_idx" ON "tables"("tenant_id");
CREATE INDEX "tables_venue_id_status_idx" ON "tables"("venue_id", "status");

CREATE TABLE "table_qr_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "key_version" INTEGER NOT NULL,
    "secret_enc" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "rotated_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "table_qr_keys_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "table_qr_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "table_qr_keys_table_id_key_version_key" ON "table_qr_keys"("table_id", "key_version");
CREATE INDEX "table_qr_keys_tenant_id_idx" ON "table_qr_keys"("tenant_id");

-- =============================================================================
-- 6.2 Catalog
-- =============================================================================

CREATE TABLE "menus" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "schedule" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "menus_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "menus_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "menus_tenant_id_idx" ON "menus"("tenant_id");
CREATE INDEX "menus_venue_id_idx" ON "menus"("venue_id");

CREATE TABLE "menu_categories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "menu_id" UUID NOT NULL,
    "parent_id" UUID,
    "name" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "icon" TEXT,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "menu_categories_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "menu_categories_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "menu_categories_tenant_id_idx" ON "menu_categories"("tenant_id");
CREATE INDEX "menu_categories_menu_id_idx" ON "menu_categories"("menu_id");

CREATE TABLE "tax_classes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "rate_bps" INTEGER NOT NULL,
    "inclusive_override" BOOLEAN,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tax_classes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tax_classes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tax_classes_rate_bps_check" CHECK ("rate_bps" >= 0)
);
CREATE INDEX "tax_classes_tenant_id_idx" ON "tax_classes"("tenant_id");
CREATE INDEX "tax_classes_venue_id_idx" ON "tax_classes"("venue_id");

CREATE TABLE "stations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "print_target" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "stations_tenant_id_idx" ON "stations"("tenant_id");
CREATE INDEX "stations_venue_id_idx" ON "stations"("venue_id");

CREATE TABLE "routing_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "match" JSONB NOT NULL,
    "station_id" UUID NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "routing_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "routing_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "routing_rules_tenant_id_idx" ON "routing_rules"("tenant_id");
CREATE INDEX "routing_rules_venue_id_idx" ON "routing_rules"("venue_id");

CREATE TABLE "menu_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "sku" TEXT,
    "base_price_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "tax_class_id" UUID,
    "prep_time_s" INTEGER NOT NULL DEFAULT 600,
    "station_id" UUID,
    "spice_level" INTEGER NOT NULL DEFAULT 0,
    "calories" INTEGER,
    "is_vegetarian" BOOLEAN NOT NULL DEFAULT false,
    "is_vegan" BOOLEAN NOT NULL DEFAULT false,
    "is_halal" BOOLEAN NOT NULL DEFAULT false,
    "is_kosher" BOOLEAN NOT NULL DEFAULT false,
    "is_gluten_free" BOOLEAN NOT NULL DEFAULT false,
    "requires_age_check" BOOLEAN NOT NULL DEFAULT false,
    "is_available" BOOLEAN NOT NULL DEFAULT true,
    "stock_count" INTEGER,
    "stock_mode" TEXT NOT NULL DEFAULT 'unlimited',
    "max_per_order" INTEGER,
    "badges" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "sort" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "menu_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "menu_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "menu_items_base_price_check" CHECK ("base_price_minor" >= 0)
);
CREATE INDEX "menu_items_tenant_id_idx" ON "menu_items"("tenant_id");
CREATE INDEX "menu_items_venue_id_category_id_idx" ON "menu_items"("venue_id", "category_id");

CREATE TABLE "item_translations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "locale" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_translations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "item_translations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "item_translations_item_id_locale_key" ON "item_translations"("item_id", "locale");
CREATE INDEX "item_translations_tenant_id_idx" ON "item_translations"("tenant_id");
CREATE INDEX "item_translations_name_trgm_idx" ON "item_translations" USING GIN ("name" gin_trgm_ops);

CREATE TABLE "media" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "storage_key" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "w" INTEGER,
    "h" INTEGER,
    "derivatives" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "media_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "media_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "media_tenant_id_idx" ON "media"("tenant_id");

CREATE TABLE "item_media" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "media_id" UUID NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "alt_text" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_media_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "item_media_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "item_media_tenant_id_idx" ON "item_media"("tenant_id");
CREATE INDEX "item_media_item_id_idx" ON "item_media"("item_id");

CREATE TABLE "item_variants" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "price_delta_minor" BIGINT,
    "absolute_price_minor" BIGINT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_variants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "item_variants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "item_variants_tenant_id_idx" ON "item_variants"("tenant_id");
CREATE INDEX "item_variants_item_id_idx" ON "item_variants"("item_id");

CREATE TABLE "allergens" (
    "code" TEXT NOT NULL,
    "icon" TEXT NOT NULL,
    CONSTRAINT "allergens_pkey" PRIMARY KEY ("code")
);

CREATE TABLE "item_allergens" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "allergen_code" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_allergens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "item_allergens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "item_allergens_level_check" CHECK ("level" IN ('contains', 'may_contain'))
);
CREATE UNIQUE INDEX "item_allergens_item_id_allergen_code_key" ON "item_allergens"("item_id", "allergen_code");
CREATE INDEX "item_allergens_tenant_id_idx" ON "item_allergens"("tenant_id");

CREATE TABLE "modifier_groups" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "min_select" INTEGER NOT NULL DEFAULT 0,
    "max_select" INTEGER NOT NULL DEFAULT 1,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "modifier_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "modifier_groups_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "modifier_groups_tenant_id_idx" ON "modifier_groups"("tenant_id");
CREATE INDEX "modifier_groups_venue_id_idx" ON "modifier_groups"("venue_id");

CREATE TABLE "modifiers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "price_delta_minor" BIGINT NOT NULL DEFAULT 0,
    "is_available" BOOLEAN NOT NULL DEFAULT true,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "allergen_overrides" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "modifiers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "modifiers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "modifiers_tenant_id_idx" ON "modifiers"("tenant_id");
CREATE INDEX "modifiers_group_id_idx" ON "modifiers"("group_id");

CREATE TABLE "item_modifier_groups" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "item_modifier_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "item_modifier_groups_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "item_modifier_groups_item_id_group_id_key" ON "item_modifier_groups"("item_id", "group_id");
CREATE INDEX "item_modifier_groups_tenant_id_idx" ON "item_modifier_groups"("tenant_id");

CREATE TABLE "deals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "rule" JSONB NOT NULL,
    "schedule" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "stackable" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "active_from" TIMESTAMPTZ(6),
    "active_to" TIMESTAMPTZ(6),
    "auto_apply" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "deals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "deals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "deals_tenant_id_idx" ON "deals"("tenant_id");
CREATE INDEX "deals_venue_id_idx" ON "deals"("venue_id");

-- =============================================================================
-- 6.3 Sessions & Ordering
-- =============================================================================

CREATE TABLE "table_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "code" CHAR(4) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(6),
    "party_size" INTEGER,
    "host_participant_id" UUID,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "version" INTEGER NOT NULL DEFAULT 1,
    "source" TEXT NOT NULL DEFAULT 'qr',
    "table_note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "table_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "table_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "table_sessions_status_check" CHECK ("status" IN ('open', 'ordering', 'paying', 'closed', 'expired', 'abandoned'))
);
CREATE UNIQUE INDEX "table_sessions_one_active_per_table_idx" ON "table_sessions"("table_id") WHERE "status" IN ('open', 'ordering', 'paying');
CREATE INDEX "table_sessions_tenant_id_idx" ON "table_sessions"("tenant_id");
CREATE INDEX "table_sessions_venue_id_status_idx" ON "table_sessions"("venue_id", "status");
CREATE INDEX "table_sessions_table_id_idx" ON "table_sessions"("table_id");

CREATE TABLE "session_participants" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "display_name" TEXT NOT NULL,
    "device_fingerprint_hash" TEXT NOT NULL,
    "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "is_host" BOOLEAN NOT NULL DEFAULT false,
    "guest_profile_id" UUID,
    "excluded_allergens" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    CONSTRAINT "session_participants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "session_participants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "session_participants_tenant_id_idx" ON "session_participants"("tenant_id");
CREATE INDEX "session_participants_session_id_idx" ON "session_participants"("session_id");

CREATE TABLE "carts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "state" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "carts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "carts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "carts_tenant_id_idx" ON "carts"("tenant_id");
CREATE INDEX "carts_session_id_idx" ON "carts"("session_id");

CREATE TABLE "cart_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "cart_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "variant_id" UUID,
    "qty" INTEGER NOT NULL,
    "modifier_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "notes" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cart_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "cart_items_qty_check" CHECK ("qty" > 0)
);
CREATE INDEX "cart_items_tenant_id_idx" ON "cart_items"("tenant_id");
CREATE INDEX "cart_items_cart_id_idx" ON "cart_items"("cart_id");

CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "business_date" DATE NOT NULL,
    "round_no" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'submitted',
    "placed_by_participant_id" UUID,
    "placed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_at" TIMESTAMPTZ(6),
    "confirmed_by_user_id" UUID,
    "rejected_reason" TEXT,
    "subtotal_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "orders_subtotal_check" CHECK ("subtotal_minor" >= 0),
    CONSTRAINT "orders_status_check" CHECK ("status" IN ('submitted', 'confirmed', 'in_progress', 'ready', 'completed', 'rejected', 'cancelled'))
);
CREATE UNIQUE INDEX "orders_venue_id_number_business_date_key" ON "orders"("venue_id", "number", "business_date");
CREATE INDEX "orders_tenant_id_idx" ON "orders"("tenant_id");
CREATE INDEX "orders_session_id_idx" ON "orders"("session_id");

CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "name_snapshot" TEXT NOT NULL,
    "variant_name" TEXT,
    "unit_price_minor" BIGINT NOT NULL,
    "tax_rate_bps" INTEGER NOT NULL,
    "tax_inclusive" BOOLEAN NOT NULL,
    "qty" INTEGER NOT NULL,
    "line_total_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "notes" TEXT,
    "station_id" UUID,
    "course" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "fired_at" TIMESTAMPTZ(6),
    "ready_at" TIMESTAMPTZ(6),
    "served_at" TIMESTAMPTZ(6),
    "voided_at" TIMESTAMPTZ(6),
    "void_reason" TEXT,
    "prep_target_s" INTEGER NOT NULL DEFAULT 600,
    "requires_age_check" BOOLEAN NOT NULL DEFAULT false,
    "allergen_snapshot" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "order_items_unit_price_check" CHECK ("unit_price_minor" >= 0),
    CONSTRAINT "order_items_line_total_check" CHECK ("line_total_minor" >= 0),
    CONSTRAINT "order_items_qty_check" CHECK ("qty" > 0),
    CONSTRAINT "order_items_status_check" CHECK ("status" IN ('pending', 'fired', 'preparing', 'ready', 'served', 'voided'))
);
CREATE INDEX "order_items_tenant_id_idx" ON "order_items"("tenant_id");
CREATE INDEX "order_items_order_id_idx" ON "order_items"("order_id");
CREATE INDEX "order_items_kds_idx" ON "order_items"("venue_id", "station_id", "status", "fired_at");

CREATE TABLE "order_item_modifiers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "name_snapshot" TEXT NOT NULL,
    "price_delta_minor" BIGINT NOT NULL,
    CONSTRAINT "order_item_modifiers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_item_modifiers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "order_item_modifiers_tenant_id_idx" ON "order_item_modifiers"("tenant_id");
CREATE INDEX "order_item_modifiers_order_item_id_idx" ON "order_item_modifiers"("order_item_id");

CREATE TABLE "order_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "actor_id" UUID,
    "actor_type" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "from_state" TEXT,
    "to_state" TEXT,
    "meta" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "order_events_tenant_id_idx" ON "order_events"("tenant_id");
CREATE INDEX "order_events_order_id_idx" ON "order_events"("order_id");

CREATE TABLE "service_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledged_at" TIMESTAMPTZ(6),
    "acknowledged_by" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "assignee_id" UUID,
    CONSTRAINT "service_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "service_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "service_requests_status_check" CHECK ("status" IN ('open', 'acknowledged', 'resolved', 'cancelled', 'escalated'))
);
CREATE INDEX "service_requests_tenant_id_idx" ON "service_requests"("tenant_id");
CREATE INDEX "service_requests_venue_id_status_idx" ON "service_requests"("venue_id", "status");

-- =============================================================================
-- 6.4 Billing & Payments
-- =============================================================================

CREATE TABLE "bills" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "subtotal_minor" BIGINT NOT NULL DEFAULT 0,
    "discount_minor" BIGINT NOT NULL DEFAULT 0,
    "service_charge_minor" BIGINT NOT NULL DEFAULT 0,
    "tax_minor" BIGINT NOT NULL DEFAULT 0,
    "tip_minor" BIGINT NOT NULL DEFAULT 0,
    "rounding_minor" BIGINT NOT NULL DEFAULT 0,
    "total_minor" BIGINT NOT NULL DEFAULT 0,
    "paid_minor" BIGINT NOT NULL DEFAULT 0,
    "balance_minor" BIGINT NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'open',
    "locked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bills_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bills_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "bills_amounts_check" CHECK (
        "subtotal_minor" >= 0 AND "discount_minor" >= 0 AND "service_charge_minor" >= 0
        AND "tax_minor" >= 0 AND "tip_minor" >= 0 AND "total_minor" >= 0
        AND "paid_minor" >= 0 AND "balance_minor" >= 0
        AND "paid_minor" <= "total_minor" + "tip_minor"
    ),
    CONSTRAINT "bills_status_check" CHECK ("status" IN ('open', 'partially_paid', 'paid', 'void'))
);
CREATE UNIQUE INDEX "bills_session_id_key" ON "bills"("session_id");
CREATE INDEX "bills_tenant_id_idx" ON "bills"("tenant_id");
CREATE INDEX "bills_venue_id_status_idx" ON "bills"("venue_id", "status");

CREATE TABLE "bill_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "tax_minor" BIGINT NOT NULL,
    "claimed_by_participant_id" UUID,
    "claim_expires_at" TIMESTAMPTZ(6),
    CONSTRAINT "bill_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bill_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "bill_lines_amounts_check" CHECK ("amount_minor" >= 0 AND "tax_minor" >= 0 AND "qty" > 0)
);
CREATE INDEX "bill_lines_tenant_id_idx" ON "bill_lines"("tenant_id");
CREATE INDEX "bill_lines_bill_id_idx" ON "bill_lines"("bill_id");

CREATE TABLE "bill_adjustments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "applied_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bill_adjustments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bill_adjustments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "bill_adjustments_tenant_id_idx" ON "bill_adjustments"("tenant_id");
CREATE INDEX "bill_adjustments_bill_id_idx" ON "bill_adjustments"("bill_id");

CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "participant_id" UUID,
    "method" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_ref" TEXT,
    "amount_minor" BIGINT NOT NULL,
    "tip_minor" BIGINT NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "status" TEXT NOT NULL DEFAULT 'initiated',
    "failure_code" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "captured_at" TIMESTAMPTZ(6),
    CONSTRAINT "payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "payments_amounts_check" CHECK ("amount_minor" >= 0 AND "tip_minor" >= 0),
    CONSTRAINT "payments_status_check" CHECK ("status" IN (
        'initiated', 'pending', 'authorized', 'awaiting_cash', 'awaiting_transfer',
        'captured', 'partially_refunded', 'refunded', 'failed', 'cancelled', 'expired'
    ))
);
CREATE UNIQUE INDEX "payments_provider_provider_ref_key" ON "payments"("provider", "provider_ref");
CREATE INDEX "payments_tenant_id_idx" ON "payments"("tenant_id");
CREATE INDEX "payments_bill_id_idx" ON "payments"("bill_id");

CREATE TABLE "payment_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "bill_line_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_allocations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "payment_allocations_amount_check" CHECK ("amount_minor" >= 0)
);
CREATE INDEX "payment_allocations_tenant_id_idx" ON "payment_allocations"("tenant_id");
CREATE INDEX "payment_allocations_payment_id_idx" ON "payment_allocations"("payment_id");

CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "issued_by_user_id" UUID NOT NULL,
    "provider_ref" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "refunds_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "refunds_amount_check" CHECK ("amount_minor" > 0)
);
CREATE INDEX "refunds_tenant_id_idx" ON "refunds"("tenant_id");
CREATE INDEX "refunds_payment_id_idx" ON "refunds"("payment_id");

CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "processed_at" TIMESTAMPTZ(6),
    "error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "webhook_events_provider_event_id_key" ON "webhook_events"("provider", "event_id");

CREATE TABLE "receipts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "payment_id" UUID,
    "receipt_number" TEXT NOT NULL,
    "email_enc" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "provider_message_id" TEXT,
    "pdf_media_id" UUID,
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "receipts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "receipts_venue_id_receipt_number_key" ON "receipts"("venue_id", "receipt_number");
CREATE INDEX "receipts_tenant_id_idx" ON "receipts"("tenant_id");

-- =============================================================================
-- 6.5 Engagement
-- =============================================================================

CREATE TABLE "wifi_configs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "ssid" TEXT NOT NULL,
    "password_enc" TEXT NOT NULL,
    "security" TEXT NOT NULL DEFAULT 'WPA2',
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "qr_payload" TEXT NOT NULL,
    "rotate_every_days" INTEGER NOT NULL DEFAULT 90,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wifi_configs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "wifi_configs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "wifi_configs_venue_id_key" ON "wifi_configs"("venue_id");
CREATE INDEX "wifi_configs_tenant_id_idx" ON "wifi_configs"("tenant_id");

CREATE TABLE "guest_profiles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "email_enc" TEXT,
    "email_blind_index" TEXT,
    "phone_enc" TEXT,
    "phone_blind_index" TEXT,
    "verified_at" TIMESTAMPTZ(6),
    "marketing_consent" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "guest_profiles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "guest_profiles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "guest_profiles_tenant_id_idx" ON "guest_profiles"("tenant_id");
CREATE INDEX "guest_profiles_tenant_id_email_blind_index_idx" ON "guest_profiles"("tenant_id", "email_blind_index");

CREATE TABLE "loyalty_accounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "guest_profile_id" UUID NOT NULL,
    "points_balance" INTEGER NOT NULL DEFAULT 0,
    "lifetime_points" INTEGER NOT NULL DEFAULT 0,
    "tier" TEXT NOT NULL DEFAULT 'bronze',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loyalty_accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "loyalty_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "loyalty_accounts_guest_profile_id_key" ON "loyalty_accounts"("guest_profile_id");
CREATE INDEX "loyalty_accounts_tenant_id_idx" ON "loyalty_accounts"("tenant_id");

CREATE TABLE "loyalty_ledger" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "delta" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "ref_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loyalty_ledger_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "loyalty_ledger_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "loyalty_ledger_account_id_reason_ref_id_key" ON "loyalty_ledger"("account_id", "reason", "ref_id");
CREATE INDEX "loyalty_ledger_tenant_id_idx" ON "loyalty_ledger"("tenant_id");

CREATE TABLE "rewards" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID,
    "name" TEXT NOT NULL,
    "points_cost" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "item_id" UUID,
    "value" INTEGER NOT NULL DEFAULT 0,
    "stock" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rewards_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "rewards_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "rewards_tenant_id_idx" ON "rewards"("tenant_id");

CREATE TABLE "redemptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "reward_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'issued',
    "applied_bill_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "redemptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "redemptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "redemptions_code_key" ON "redemptions"("code");
CREATE INDEX "redemptions_tenant_id_idx" ON "redemptions"("tenant_id");

CREATE TABLE "game_rooms" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "game_type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'lobby',
    "mode" TEXT NOT NULL,
    "seed" INTEGER NOT NULL,
    "state_snapshot" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "game_rooms_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "game_rooms_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "game_rooms_tenant_id_idx" ON "game_rooms"("tenant_id");
CREATE INDEX "game_rooms_venue_id_idx" ON "game_rooms"("venue_id");

CREATE TABLE "game_players" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "score" INTEGER NOT NULL DEFAULT 0,
    "result" TEXT,
    CONSTRAINT "game_players_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "game_players_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "game_players_tenant_id_idx" ON "game_players"("tenant_id");
CREATE INDEX "game_players_room_id_idx" ON "game_players"("room_id");

CREATE TABLE "leaderboards" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "game_type" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "participant_label" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    CONSTRAINT "leaderboards_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "leaderboards_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "leaderboards_tenant_id_idx" ON "leaderboards"("tenant_id");
CREATE INDEX "leaderboards_venue_id_game_type_period_idx" ON "leaderboards"("venue_id", "game_type", "period");

CREATE TABLE "reviews" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "shared_to_google_clicked" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "reviews_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "reviews_rating_check" CHECK ("rating" BETWEEN 1 AND 5)
);
CREATE UNIQUE INDEX "reviews_session_id_key" ON "reviews"("session_id");
CREATE INDEX "reviews_tenant_id_idx" ON "reviews"("tenant_id");

CREATE TABLE "feedback_private" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "contact_ok" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "feedback_private_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "feedback_private_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "feedback_private_tenant_id_idx" ON "feedback_private"("tenant_id");

-- =============================================================================
-- 6.6 Platform
-- =============================================================================

CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "actor_id" UUID,
    "actor_type" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT,
    "before_json" JSONB,
    "after_json" JSONB,
    "ip" TEXT,
    "ua" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "audit_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "audit_logs_tenant_id_created_at_idx" ON "audit_logs"("tenant_id", "created_at");

CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "room" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "outbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "outbox_events_published_at_seq_idx" ON "outbox_events"("published_at", "seq");
CREATE INDEX "outbox_events_tenant_id_idx" ON "outbox_events"("tenant_id");
CREATE INDEX "outbox_events_room_seq_idx" ON "outbox_events"("room", "seq");

CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "status_code" INTEGER NOT NULL,
    "response" JSONB NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "idempotency_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_scope_key_key" ON "idempotency_keys"("tenant_id", "scope", "key");
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

CREATE TABLE "feature_flags" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID,
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "feature_flags_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "feature_flags_tenant_id_venue_id_key_key" ON "feature_flags"("tenant_id", "venue_id", "key");
CREATE INDEX "feature_flags_tenant_id_idx" ON "feature_flags"("tenant_id");

CREATE TABLE "job_failures" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "queue" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "error" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "job_failures_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "job_failures_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "job_failures_tenant_id_idx" ON "job_failures"("tenant_id");

-- =============================================================================
-- Append-only ledger enforcement (§6.7)
-- =============================================================================

CREATE OR REPLACE FUNCTION prevent_append_only_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Table % is append-only; % operations are prohibited', TG_TABLE_NAME, TG_OP;
END;
$$;

CREATE TRIGGER order_events_append_only
    BEFORE UPDATE OR DELETE ON "order_events"
    FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

CREATE TRIGGER loyalty_ledger_append_only
    BEFORE UPDATE OR DELETE ON "loyalty_ledger"
    FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

CREATE TRIGGER audit_logs_append_only
    BEFORE UPDATE OR DELETE ON "audit_logs"
    FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

-- =============================================================================
-- Non-bypass runtime role + Row-Level Security across all tenant tables (§5.2)
-- =============================================================================

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tableflow_app') THEN
        CREATE ROLE tableflow_app LOGIN PASSWORD 'tableflow_app' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
EXCEPTION
    WHEN insufficient_privilege THEN
        RAISE NOTICE 'Skipping role creation due to insufficient_privilege; ensure tableflow_app exists';
END
$$;

GRANT USAGE ON SCHEMA public TO tableflow_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tableflow_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tableflow_app;
REVOKE UPDATE, DELETE ON "order_events", "loyalty_ledger", "audit_logs" FROM tableflow_app;

ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "tenants"
    USING (
        current_setting('app.bypass_rls', true) = 'on'
        OR "id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    WITH CHECK (
        current_setting('app.bypass_rls', true) = 'on'
        OR "id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    );

DO $$
DECLARE
    tbl RECORD;
BEGIN
    FOR tbl IN
        SELECT c.table_name
        FROM information_schema.columns c
        JOIN information_schema.tables t
          ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public'
          AND t.table_type = 'BASE TABLE'
          AND c.column_name = 'tenant_id'
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl.table_name);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl.table_name);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl.table_name);
        EXECUTE format(
            'CREATE POLICY tenant_isolation ON %I
             USING (
                 current_setting(''app.bypass_rls'', true) = ''on''
                 OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
             )
             WITH CHECK (
                 current_setting(''app.bypass_rls'', true) = ''on''
                 OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
             )',
            tbl.table_name
        );
    END LOOP;
END
$$;
