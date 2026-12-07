-- ============================================================
-- ReqFlow Schema
-- Canonical snapshot for a NEW Supabase database: run top to bottom, once.
-- Includes CDL/editor and direct RESTOCK release; no follow-up workflow SQL is needed.
-- Existing deployments: use cdl-migration.sql, cdl-editor-update.sql, then restock-direct-release.sql.
-- Import users, category/supercategory taxonomy, catalog, buyer defaults and CDL mappings.
-- Provision public Storage buckets reqflow_images, reqflow_audio, reqflow_attachments.
-- ============================================================


-- ============================================================
-- ENUMS
-- ============================================================

CREATE TYPE requirement_type AS ENUM (
  'RESTOCK',
  'NEW_LABEL',
  'NEW_VARIETY'
);

CREATE TYPE requirement_status AS ENUM (
  'DRAFT',
  'PENDING_CDL_REVIEW',
  'CDL_REJECTED',
  'OPEN',
  'IN_PROCESS',
  'REVIEW_FOR_COMPLETION',
  'COMPLETED',
  'INCOMPLETE',
  'PARTIALLY_COMPLETE',
  'CANNOT_BE_DONE',
  'AUTO_CLOSED',
  'AUTO_COMPLETED'
);

CREATE TYPE status_change_type AS ENUM (
  'STATUS_CHANGE',
  'ASSIGNMENT_CHANGE',
  'FIELD_UPDATE',
  'CATEGORY_CHANGE'
);


-- ============================================================
-- USERS
-- id is an external integer ID passed via URL param
-- ============================================================

CREATE TABLE IF NOT EXISTS users (
  id             BIGINT PRIMARY KEY,
  skid           TEXT,
  name           TEXT NOT NULL,
  role           TEXT NOT NULL,
  "isCDL"        BOOLEAN NOT NULL DEFAULT FALSE,
  phone          TEXT,
  darkstore_id   TEXT,
  darkstore_name TEXT,
  managerid      BIGINT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_cdl_role_check CHECK (NOT "isCDL" OR role = 'bijnisBuyer')
);


-- ============================================================
-- CATEGORIES
-- ============================================================

CREATE TABLE IF NOT EXISTS categories (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_name      TEXT NOT NULL UNIQUE,
  supercategory_id   INTEGER,
  supercategory_name TEXT
);

-- Import the real taxonomy (e.g. supercategory 1 = Footwear, 2 = Apparels).
-- category_name must match values used by the form / AI configuration.

CREATE TABLE IF NOT EXISTS cdl_assignments (
  warehouse_id TEXT NOT NULL,
  supercategory_id TEXT NOT NULL,
  cdl_user_id BIGINT NOT NULL REFERENCES users(id),
  cdl_name TEXT,       -- Optional import/display metadata; users.name is authoritative in UI.
  darkstore_name TEXT, -- Optional import/display metadata; not used for routing.
  PRIMARY KEY (warehouse_id, supercategory_id)
);
ALTER TABLE cdl_assignments ENABLE ROW LEVEL SECURITY;

-- warehouse_id matches users.darkstore_id, NOT the dictionary's sellerid.
CREATE TABLE IF NOT EXISTS category_buyer_defaults (
  category_name TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id)
);
-- Import deployment-specific category -> supply buyer mappings after importing users.


-- ============================================================
-- REQUIREMENTS
-- ============================================================

CREATE TABLE IF NOT EXISTS requirements (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type                requirement_type NOT NULL,
  status              requirement_status NOT NULL DEFAULT 'DRAFT',

  -- Label info
  label_name          TEXT,
  label_id            TEXT,
  is_generic          BOOLEAN NOT NULL DEFAULT FALSE,

  -- Category (denormalized name stored alongside FK for query convenience)
  category_id         UUID REFERENCES categories(id) ON DELETE SET NULL,
  category_name       TEXT,

  -- Dates
  expiry_date         DATE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Quantity required (mandatory for NEW_LABEL and NEW_VARIETY)
  qty_required        VARCHAR,

  -- Expected price (application-required and > 0 for NEW_LABEL and NEW_VARIETY)
  expected_price      NUMERIC(10,2),

  -- Free text
  notes               TEXT,
  remarks             TEXT,

  -- JSON fields
  -- attachments: array of { url: string, file_name: string, storage_path: string }
  attachments         JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- comment_log: array of { userId, name, comment, date, attachments?: string[] }
  comment_log         JSONB NOT NULL DEFAULT '[]'::jsonb,

  -- Creator
  created_by          BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,

  -- Last writer (used by status_update_log trigger to record changed_by)
  updated_by          BIGINT REFERENCES users(id) ON DELETE SET NULL,

  -- CDL ownership is separate from supply ownership.
  cdl_user_id          BIGINT REFERENCES users(id),
  submitted_at        TIMESTAMPTZ,
  reviewed_at         TIMESTAMPTZ,
  cdl_rejection_reason TEXT,
  parent_requirement_id UUID REFERENCES requirements(id) ON DELETE SET NULL,
  products_suggested_count INT NOT NULL DEFAULT 0,

  -- Supply assignment occurs on RESTOCK submission/reopen or CDL approval (OPEN).
  assigned_to_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  assigned_date       TIMESTAMPTZ
);

-- Indexes for common query patterns
CREATE INDEX idx_requirements_created_by   ON requirements(created_by);
CREATE INDEX idx_requirements_status       ON requirements(status);
CREATE INDEX idx_requirements_type         ON requirements(type);
CREATE INDEX idx_requirements_assigned_to  ON requirements(assigned_to_user_id);
CREATE INDEX idx_requirements_created_at   ON requirements(created_at DESC);
CREATE INDEX idx_requirements_cdl ON requirements(cdl_user_id, status);


-- ============================================================
-- REQUIREMENT PRODUCTS (captured catalog products or typed product details)
-- ============================================================

CREATE TABLE IF NOT EXISTS requirement_products (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requirement_id   UUID NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  product_id       TEXT,
  product_name     TEXT NOT NULL,
  notes            TEXT
);

CREATE INDEX idx_req_products_requirement_id ON requirement_products(requirement_id);


-- ============================================================
-- STATUS UPDATE LOG
-- Tracks status changes, assignment changes, and field updates
-- ============================================================

CREATE TABLE IF NOT EXISTS status_update_log (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requirement_id   UUID NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  changed_by       BIGINT REFERENCES users(id) ON DELETE SET NULL,  -- nullable: NULL means unknown/external update
  change_type      status_change_type NOT NULL,
  old_value        TEXT,
  new_value        TEXT NOT NULL,
  changed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_status_log_requirement_id ON status_update_log(requirement_id);
CREATE INDEX idx_status_log_changed_at     ON status_update_log(changed_at DESC);


-- ============================================================
-- AI EXTRACTIONS
-- Stores structured JSON output from AI processing per requirement
-- ============================================================

CREATE TABLE IF NOT EXISTS ai_extractions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requirement_id   UUID NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  extracted_data   JSONB NOT NULL DEFAULT '{}'::jsonb,
  model_used       TEXT,
  extracted_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ai_extractions_requirement_id ON ai_extractions(requirement_id);


-- ============================================================
-- AUTO-UPDATE updated_at ON requirements
-- ============================================================

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER requirements_updated_at
  BEFORE UPDATE ON requirements
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();


-- ============================================================
-- STATUS / ASSIGNMENT CHANGE AUDIT TRIGGER
-- Fires AFTER UPDATE on requirements.
-- Reads NEW.updated_by as changed_by (NULL if not set by caller).
-- ============================================================

CREATE OR REPLACE FUNCTION log_requirement_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  -- STATUS_CHANGE
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO status_update_log (requirement_id, changed_by, change_type, old_value, new_value)
    VALUES (NEW.id, NEW.updated_by, 'STATUS_CHANGE', OLD.status::TEXT, NEW.status::TEXT);
  END IF;

  -- ASSIGNMENT_CHANGE
  IF OLD.assigned_to_user_id IS DISTINCT FROM NEW.assigned_to_user_id THEN
    INSERT INTO status_update_log (requirement_id, changed_by, change_type, old_value, new_value)
    VALUES (
      NEW.id,
      NEW.updated_by,
      'ASSIGNMENT_CHANGE',
      OLD.assigned_to_user_id::TEXT,
      COALESCE(NEW.assigned_to_user_id::TEXT, 'NULL')
    );
  END IF;

  -- CATEGORY_CHANGE
  IF OLD.category_name IS DISTINCT FROM NEW.category_name THEN
    INSERT INTO status_update_log (requirement_id, changed_by, change_type, old_value, new_value)
    VALUES (
      NEW.id,
      NEW.updated_by,
      'CATEGORY_CHANGE',
      OLD.category_name,
      NEW.category_name
    );
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER log_requirement_changes_trigger
  AFTER UPDATE ON requirements
  FOR EACH ROW
  EXECUTE FUNCTION log_requirement_changes();


-- ============================================================
-- MIGRATIONS (run if applying to an existing DB)
-- ============================================================

-- Add parent_requirement_id to support re-opened (cloned) requirements
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS parent_requirement_id UUID REFERENCES requirements(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_requirements_parent_id ON requirements(parent_requirement_id);

-- ============================================================
-- MIGRATIONS (run if applying to an existing DB)
-- ============================================================

-- Add qty_required field (mandatory for NEW_LABEL and NEW_VARIETY)
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS qty_required VARCHAR;

-- Add expected_price field (application-required and > 0 for NEW_LABEL and NEW_VARIETY)
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS expected_price NUMERIC(10,2);

-- Application logic permits generic requirements only for NEW_VARIETY.
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS is_generic BOOLEAN NOT NULL DEFAULT FALSE;

-- Add updated_by to requirements (used by audit trigger)
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL;

-- Make changed_by nullable in status_update_log (unknown/external updates have no user)
ALTER TABLE status_update_log ALTER COLUMN changed_by DROP NOT NULL;

-- Add skid and managerid to users
ALTER TABLE users ADD COLUMN IF NOT EXISTS skid TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS managerid BIGINT;

-- Add buyer and supply TL columns to brand_product_data
-- Create the catalog before migration-safe ALTERs (also supports a fresh database).
CREATE TABLE IF NOT EXISTS brand_product_data (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_name TEXT NOT NULL,
  brand_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  product_id TEXT NOT NULL,
  bijnis_buyer_id TEXT,
  bijnis_buyer_name TEXT,
  supply_tl_id TEXT,
  supply_tl_name TEXT,
  category_name TEXT,
  image TEXT,
  article_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE brand_product_data ADD COLUMN IF NOT EXISTS bijnis_buyer_id TEXT;
ALTER TABLE brand_product_data ADD COLUMN IF NOT EXISTS bijnis_buyer_name TEXT;
ALTER TABLE brand_product_data ADD COLUMN IF NOT EXISTS supply_tl_id TEXT;
ALTER TABLE brand_product_data ADD COLUMN IF NOT EXISTS supply_tl_name TEXT;

-- Add category column to brand_product_data for scoped fuzzy search
ALTER TABLE brand_product_data ADD COLUMN IF NOT EXISTS category_name TEXT;

-- Add image and article_code columns to brand_product_data for product selection UI
ALTER TABLE brand_product_data ADD COLUMN IF NOT EXISTS image TEXT;
ALTER TABLE brand_product_data ADD COLUMN IF NOT EXISTS article_code TEXT;

-- Add raw notes column (original user input before AI extraction)
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS notes TEXT;

-- Add CATEGORY_CHANGE enum value (safe to re-run; fails gracefully if already present)
ALTER TYPE status_change_type ADD VALUE IF NOT EXISTS 'CATEGORY_CHANGE';

-- Recreate trigger to include CATEGORY_CHANGE logging
DROP TRIGGER IF EXISTS log_requirement_changes_trigger ON requirements;
CREATE TRIGGER log_requirement_changes_trigger
  AFTER UPDATE ON requirements
  FOR EACH ROW
  EXECUTE FUNCTION log_requirement_changes();

-- ============================================================
-- MAPPED PRODUCTS (Suggested products from trading API)
-- ============================================================

ALTER TABLE requirements ADD COLUMN IF NOT EXISTS products_suggested_count INT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS mapped_products (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  productid               TEXT NOT NULL,
  requirementid           UUID NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  brandid                 TEXT,
  productname             TEXT,
  variantid               TEXT NOT NULL,
  landingprice            NUMERIC(10,2),
  image_url               TEXT,
  article_code            TEXT,
  gender                  TEXT,
  availablestock          TEXT,
  colorname               TEXT,
  stock_blocking_live_on  TIMESTAMPTZ,
  createdby               BIGINT REFERENCES users(id) ON DELETE SET NULL,
  createdat               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updatedat               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Migration-safe addition for existing databases
ALTER TABLE mapped_products ADD COLUMN IF NOT EXISTS stock_blocking_live_on TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mapped_products_req_variant ON mapped_products(requirementid, variantid);
CREATE INDEX IF NOT EXISTS idx_mapped_products_stock_blocking ON mapped_products(stock_blocking_live_on);
CREATE INDEX IF NOT EXISTS idx_mapped_products_requirementid ON mapped_products(requirementid);
CREATE INDEX IF NOT EXISTS idx_mapped_products_updatedat ON mapped_products(updatedat DESC);


-- ============================================================
-- BRAND PRODUCT DATA
-- Master catalog for fuzzy-matching label and product names
-- before saving requirements. Upload data via CSV import.
-- ============================================================

-- The table is defined above, before its migration-safe ALTER statements.

-- Drop old btree indexes (replaced by GiST below)
DROP INDEX IF EXISTS idx_brand_product_brand_name;
DROP INDEX IF EXISTS idx_brand_product_product_name;

-- Enable trigram extension (run once; safe to re-run)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- GiST trigram indexes for fast similarity search
CREATE INDEX IF NOT EXISTS idx_brand_trgm   ON brand_product_data USING gist (brand_name   gist_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_product_trgm ON brand_product_data USING gist (product_name gist_trgm_ops);

-- Index for category-scoped fuzzy search
CREATE INDEX IF NOT EXISTS idx_brand_product_category ON brand_product_data(category_name);


-- ============================================================
-- FUZZY SEARCH RPC FUNCTIONS
-- Called from /api/brand-product/fuzzy-search via supabase.rpc()
-- ============================================================

-- Returns distinct brands closest to the query string.
-- Deduplication: DISTINCT ON (lower(brand_name)) so each unique
-- brand name appears only once regardless of how many products it has.
-- supply_tl_id / supply_tl_name are sourced from the highest-scoring row per brand.
CREATE OR REPLACE FUNCTION fuzzy_search_brands(query TEXT, result_limit INT DEFAULT 5)
RETURNS TABLE (brand_name TEXT, brand_id TEXT, supply_tl_id TEXT, supply_tl_name TEXT, score REAL)
LANGUAGE sql STABLE
AS $$
  SELECT b.brand_name, b.brand_id, b.supply_tl_id, b.supply_tl_name, b.score
  FROM (
    SELECT DISTINCT ON (lower(b2.brand_name))
      b2.brand_name,
      b2.brand_id,
      b2.supply_tl_id,
      b2.supply_tl_name,
      similarity(b2.brand_name, query) AS score
    FROM brand_product_data b2
    WHERE similarity(b2.brand_name, query) > 0.15
    ORDER BY lower(b2.brand_name), similarity(b2.brand_name, query) DESC
  ) b
  ORDER BY b.score DESC
  LIMIT result_limit;
$$;

-- Returns distinct products closest to the query string.
-- DISTINCT ON (lower(product_name)) deduplicates product name variants.
-- brand_id / brand_name let the client derive label info from a matched product.
-- bijnis_buyer_id / bijnis_buyer_name are sourced from the highest-scoring row per product.
CREATE OR REPLACE FUNCTION fuzzy_search_products(query TEXT, result_limit INT DEFAULT 5, category_filter TEXT DEFAULT NULL)
RETURNS TABLE (product_name TEXT, product_id TEXT, brand_id TEXT, brand_name TEXT, bijnis_buyer_id TEXT, bijnis_buyer_name TEXT, score REAL)
LANGUAGE sql STABLE
AS $$
  SELECT p.product_name, p.product_id, p.brand_id, p.brand_name, p.bijnis_buyer_id, p.bijnis_buyer_name, p.score
  FROM (
    SELECT DISTINCT ON (lower(p2.product_name))
      p2.product_name,
      p2.product_id,
      p2.brand_id,
      p2.brand_name,
      p2.bijnis_buyer_id,
      p2.bijnis_buyer_name,
      similarity(p2.product_name, query) AS score
    FROM brand_product_data p2
    WHERE (
      similarity(p2.product_name, query) > 0.15
      OR (LENGTH(query) < 3 AND p2.product_name ILIKE '%' || query || '%')
    )
      AND (category_filter IS NULL OR p2.category_name = category_filter)
    ORDER BY lower(p2.product_name), similarity(p2.product_name, query) DESC
  ) p
  ORDER BY p.score DESC
  LIMIT result_limit;
$$;


-- ============================================================
-- MIGRATION-SAFE: Add missing enum values to existing DBs
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum
    WHERE enumlabel = 'CANNOT_BE_DONE'
    AND enumtypid = (SELECT oid FROM pg_type WHERE typname = 'requirement_status')
  ) THEN
    ALTER TYPE requirement_status ADD VALUE 'CANNOT_BE_DONE';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_enum
    WHERE enumlabel = 'AUTO_CLOSED'
    AND enumtypid = (SELECT oid FROM pg_type WHERE typname = 'requirement_status')
  ) THEN
    ALTER TYPE requirement_status ADD VALUE 'AUTO_CLOSED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_enum
    WHERE enumlabel = 'AUTO_COMPLETED'
    AND enumtypid = (SELECT oid FROM pg_type WHERE typname = 'requirement_status')
  ) THEN
    ALTER TYPE requirement_status ADD VALUE 'AUTO_COMPLETED';
  END IF;
END $$;


-- ============================================================
-- AUTO-CLOSE STALE REQUIREMENTS (pg_cron)
-- ============================================================

-- Enable cron extension (run once; safe to re-run)
CREATE EXTENSION IF NOT EXISTS pg_cron;

-- Only supply-stage requirements; CDL waiting time never consumes the 30-day window.
CREATE OR REPLACE FUNCTION auto_close_stale_requirements() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE requirements SET status = 'AUTO_CLOSED', updated_by = NULL,
    comment_log = COALESCE(comment_log,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'userId',0,'name','System','comment','Automatically closed after 30 days in supply.','date',now()))
  WHERE status IN ('OPEN','IN_PROCESS') AND COALESCE(reviewed_at,submitted_at,created_at) < now() - interval '30 days';
END $$;

-- Schedule: run every day at 02:00 UTC
SELECT cron.schedule(
  'auto-close-stale-requirements',
  '0 2 * * *',
  'SELECT auto_close_stale_requirements()'
);


-- ============================================================
-- AUTO-COMPLETE REVIEW REQUIREMENTS (pg_cron)
-- ============================================================

-- Function: auto-complete requirements that have been in REVIEW_FOR_COMPLETION for 10+ days
CREATE OR REPLACE FUNCTION auto_complete_review_requirements()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE requirements r
    SET status = 'AUTO_COMPLETED',
        updated_by = NULL,
        comment_log = COALESCE(comment_log, '[]'::JSONB) || jsonb_build_array(
          jsonb_build_object(
            'userId', 0,
            'name', 'System',
            'comment', 'Automatically completed after 10 days in Review for Completion with no action.',
            'date', NOW()
          )
        )
    WHERE r.status = 'REVIEW_FOR_COMPLETION'
      AND (
        SELECT MAX(changed_at) FROM status_update_log
        WHERE requirement_id = r.id AND change_type = 'STATUS_CHANGE'
          AND new_value = 'REVIEW_FOR_COMPLETION'
      ) < NOW() - INTERVAL '10 days';
END;
$$;

-- Schedule: run every day at 02:00 UTC
SELECT cron.schedule(
  'auto-complete-review-requirements',
  '0 2 * * *',
  'SELECT auto_complete_review_requirements()'
);

-- ============================================================
-- PUSH SUBSCRIPTIONS / ATOMIC CHAT APPEND
-- ============================================================

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_info TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION append_comment(req_id UUID, new_comment JSONB)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE requirements SET comment_log = COALESCE(comment_log,'[]'::jsonb) || jsonb_build_array(new_comment)
  WHERE id = req_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Requirement not found'; END IF;
END $$;
REVOKE ALL ON FUNCTION append_comment(UUID,JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION append_comment(UUID,JSONB) TO service_role;

-- ============================================================
-- CDL ROUTING / ELIGIBILITY / PENDING-QUEUE REFRESH
-- ============================================================

CREATE OR REPLACE FUNCTION resolve_cdl(p_category UUID, p_creator BIGINT)
RETURNS BIGINT LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT m.cdl_user_id FROM categories c
  JOIN users trader ON trader.id = p_creator
  JOIN cdl_assignments m ON m.warehouse_id = trader.darkstore_id::text
    AND m.supercategory_id = COALESCE(to_jsonb(c)->>'supercategory_id',
      to_jsonb(c)->>'super_category_id', to_jsonb(c)->>'supercategoryid',
      to_jsonb(c)->>'superCategoryId')
  JOIN users reviewer ON reviewer.id = m.cdl_user_id
    AND reviewer.role = 'bijnisBuyer' AND reviewer."isCDL"
  WHERE c.id = p_category
$$;

CREATE OR REPLACE FUNCTION check_cdl_mapping() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.cdl_user_id AND role = 'bijnisBuyer' AND "isCDL") THEN
    RAISE EXCEPTION 'Mapped user must be a bijnisBuyer with isCDL enabled';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cdl_mapping_eligibility BEFORE INSERT OR UPDATE ON cdl_assignments
FOR EACH ROW EXECUTE FUNCTION check_cdl_mapping();

CREATE OR REPLACE FUNCTION refresh_pending_cdl_assignments() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE requirements r SET cdl_user_id = resolve_cdl(r.category_id,r.created_by), updated_by = NULL
  WHERE r.type IN ('NEW_LABEL','NEW_VARIETY') AND r.status::text = 'PENDING_CDL_REVIEW'
    AND r.cdl_user_id IS DISTINCT FROM resolve_cdl(r.category_id,r.created_by);
  RETURN NULL;
END $$;
CREATE TRIGGER refresh_cdl_mapping AFTER INSERT OR UPDATE OR DELETE ON cdl_assignments
FOR EACH STATEMENT EXECUTE FUNCTION refresh_pending_cdl_assignments();
CREATE TRIGGER refresh_cdl_eligibility AFTER UPDATE OF "isCDL", role ON users
FOR EACH STATEMENT EXECUTE FUNCTION refresh_pending_cdl_assignments();

-- ============================================================
-- Shared supply routing used by direct RESTOCK release and CDL approval.
CREATE OR REPLACE FUNCTION resolve_supply_owner(p_products JSONB, p_label_id TEXT, p_category_name TEXT, p_generic BOOLEAN)
RETURNS BIGINT LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE assignee BIGINT;
BEGIN
  IF NOT p_generic THEN
    SELECT u.id INTO assignee FROM jsonb_array_elements(p_products) p
      JOIN brand_product_data b ON b.product_id = p->>'product_id'
      JOIN users u ON u.id::text = b.bijnis_buyer_id ORDER BY u.id LIMIT 1;
    IF assignee IS NULL AND p_label_id IS NOT NULL THEN
      SELECT u.id INTO assignee FROM brand_product_data b JOIN users u ON u.id::text = b.supply_tl_id
        WHERE b.brand_id = p_label_id ORDER BY u.id LIMIT 1;
    END IF;
  END IF;
  IF assignee IS NULL THEN SELECT user_id INTO assignee FROM category_buyer_defaults WHERE category_name = p_category_name; END IF;
  RETURN assignee;
END $$;

-- TRANSACTIONAL WORKFLOW (final restock-direct-release.sql version)
-- RESTOCK SUBMIT/REOPEN -> OPEN + supply routing; NEW_LABEL/NEW_VARIETY -> pending.
-- APPROVE -> OPEN + supply routing; REJECT -> terminal (CDL types only).
-- No clarification workflow or review_decision/version fields.
-- The API additionally restricts category edits to the CDL's mapped supercategories
-- for the creator's warehouse and validates new attachment URLs/ownership.
-- Trader notes/image minimum is enforced in the creation form + API, before upload.
-- ============================================================

CREATE OR REPLACE FUNCTION cdl_requirement_action(
  p_id UUID, p_user BIGINT, p_action TEXT, p_data JSONB DEFAULT '{}'::jsonb,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  r requirements%ROWTYPE;
  before_row JSONB;
  before_products JSONB;
  products JSONB;
  additions JSONB;
  category UUID;
  reviewer BIGINT;
  assignee BIGINT;
  new_id UUID;
  corrected requirement_type;
  field TEXT;
  release_to_supply BOOLEAN;
BEGIN
  SELECT * INTO r FROM requirements WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Requirement not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN RAISE EXCEPTION 'User not found'; END IF;

  IF p_action = 'REOPEN' THEN
    IF r.created_by <> p_user OR r.status::text NOT IN ('INCOMPLETE','CANNOT_BE_DONE','AUTO_CLOSED') THEN
      RAISE EXCEPTION 'Reopening is not allowed';
    END IF;
    IF (p_data->>'expiry_date')::date IS NULL OR (p_data->>'expiry_date')::date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
      RAISE EXCEPTION 'A new current or future deadline is required';
    END IF;
    -- Reopening copies saved data; only the new deadline is accepted as input.
    p_data := jsonb_build_object('expiry_date',p_data->'expiry_date');
    IF r.type <> 'RESTOCK' THEN
      SELECT c.id INTO category FROM categories c WHERE lower(COALESCE(to_jsonb(c)->>'category_name',to_jsonb(c)->>'name')) = lower(r.category_name) LIMIT 1;
      reviewer := resolve_cdl(category, r.created_by);
      INSERT INTO requirements(type,status,label_name,label_id,is_generic,category_id,category_name,
        expiry_date,notes,remarks,qty_required,expected_price,attachments,created_by,updated_by,
        parent_requirement_id,cdl_user_id,submitted_at)
      VALUES(r.type,'PENDING_CDL_REVIEW',r.label_name,r.label_id,r.is_generic,category,r.category_name,
        (p_data->>'expiry_date')::date,r.notes,r.remarks,r.qty_required,r.expected_price,r.attachments,
        r.created_by,p_user,r.id,reviewer,now()) RETURNING id INTO new_id;
      INSERT INTO requirement_products(requirement_id,product_id,product_name,notes)
        SELECT new_id,product_id,product_name,notes FROM requirement_products WHERE requirement_id = r.id;
      INSERT INTO status_update_log(requirement_id,changed_by,change_type,new_value)
        VALUES(new_id,p_user,'STATUS_CHANGE','PENDING_CDL_REVIEW');
      RETURN jsonb_build_object('id',new_id,'type',r.type,'status','PENDING_CDL_REVIEW','notify_user_id',reviewer,'creator_id',r.created_by);
    END IF;
    -- RESTOCK clones continue through catalog validation and shared supply routing below.
  ELSIF p_action = 'SUBMIT' THEN
    IF r.created_by <> p_user OR r.status::text <> 'DRAFT' THEN RAISE EXCEPTION 'Only the creator can submit a draft'; END IF;
    IF p_data ? 'type' AND p_data->>'type' <> r.type::text THEN RAISE EXCEPTION 'Requirement type does not match draft'; END IF;
    IF p_data ? 'is_generic' AND (p_data->>'is_generic')::boolean <> r.is_generic THEN RAISE EXCEPTION 'Generic flag does not match draft'; END IF;
  ELSIF p_action IN ('APPROVE','REJECT') THEN
    IF r.type = 'RESTOCK' THEN RAISE EXCEPTION 'Restock requirements do not require CDL review'; END IF;
    IF r.status::text <> 'PENDING_CDL_REVIEW' THEN RAISE EXCEPTION 'Requirement is no longer pending review'; END IF;
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND role = 'bijnisBuyer' AND "isCDL") THEN
      RAISE EXCEPTION 'CDL permission required';
    END IF;
    reviewer := resolve_cdl(r.category_id, r.created_by);
    IF COALESCE(r.cdl_user_id, reviewer, 0) <> p_user THEN RAISE EXCEPTION 'Requirement belongs to another CDL'; END IF;
    IF p_expected_updated_at IS NULL OR p_expected_updated_at <> r.updated_at THEN
      RAISE EXCEPTION 'Requirement changed. Refresh before reviewing';
    END IF;
    IF p_action = 'REJECT' THEN
      IF COALESCE(trim(p_data->>'reason'),'') = '' THEN RAISE EXCEPTION 'Rejection reason is required'; END IF;
      UPDATE requirements SET status = 'CDL_REJECTED', cdl_user_id = p_user,
        reviewed_at = now(), cdl_rejection_reason = trim(p_data->>'reason'), updated_by = p_user WHERE id = r.id;
      RETURN jsonb_build_object('id',r.id,'type',r.type,'status','CDL_REJECTED','notify_user_id',r.created_by);
    END IF;
  ELSE RAISE EXCEPTION 'Unknown action';
  END IF;

  before_row := to_jsonb(r);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',product_id,'product_name',product_name,'notes',notes) ORDER BY id),'[]')
    INTO before_products FROM requirement_products WHERE requirement_id = r.id;
  products := COALESCE(p_data->'products', before_products);
  IF jsonb_typeof(products) <> 'array' THEN RAISE EXCEPTION 'Products must be an array'; END IF;

  IF p_action = 'APPROVE' AND p_data ? 'is_generic' THEN
    IF jsonb_typeof(p_data->'is_generic') <> 'boolean' THEN RAISE EXCEPTION 'Generic flag must be boolean'; END IF;
    r.is_generic := (p_data->>'is_generic')::boolean;
  END IF;
  IF r.is_generic AND r.type <> 'NEW_VARIETY' THEN RAISE EXCEPTION 'Only New Variety requirements can be generic'; END IF;
  r.label_name := COALESCE(p_data->>'label_name',r.label_name);
  IF p_data ? 'label_id' THEN r.label_id := NULLIF(p_data->>'label_id',''); END IF;
  r.category_name := COALESCE(p_data->>'category_name',r.category_name);
  r.expiry_date := COALESCE((p_data->>'expiry_date')::date,r.expiry_date);
  IF (p_action = 'APPROVE' OR r.type = 'RESTOCK') AND r.expiry_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'Expiry date must be today or later';
  END IF;
  r.qty_required := COALESCE(p_data->>'qty_required',r.qty_required);
  IF p_data ? 'expected_price' THEN r.expected_price := (p_data->>'expected_price')::numeric; END IF;
  r.remarks := COALESCE(p_data->>'remarks',r.remarks);
  IF r.is_generic THEN r.label_id := NULL; END IF;
  IF r.type <> 'RESTOCK' AND (
    (NOT r.is_generic AND COALESCE(trim(r.label_name),'') = '') OR
    COALESCE(trim(r.qty_required),'') = '' OR COALESCE(r.expected_price,0) <= 0
  ) THEN RAISE EXCEPTION 'Label, quantity and a positive expected price are required'; END IF;
  IF r.expiry_date IS NULL OR COALESCE(trim(r.category_name),'') = '' THEN RAISE EXCEPTION 'Category and expiry date are required'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(products) p WHERE COALESCE(trim(p->>'product_name'),'') = '') THEN
    RAISE EXCEPTION 'Product names cannot be empty';
  END IF;
  IF r.type = 'RESTOCK' AND (r.label_id IS NULL OR jsonb_array_length(products) = 0) THEN RAISE EXCEPTION 'Restock requires a catalog label and products'; END IF;
  IF r.label_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM brand_product_data WHERE brand_id = r.label_id) THEN RAISE EXCEPTION 'Selected catalog label no longer exists'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(products) p WHERE NULLIF(p->>'product_id','') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM brand_product_data b WHERE b.product_id = p->>'product_id'
      AND (r.type <> 'RESTOCK' OR b.brand_id = r.label_id))) THEN
    RAISE EXCEPTION 'Selected catalog product is invalid or does not belong to the restock label';
  END IF;
  IF r.type = 'RESTOCK' AND EXISTS (SELECT 1 FROM jsonb_array_elements(products) p WHERE NULLIF(p->>'product_id','') IS NULL) THEN RAISE EXCEPTION 'Restock products must be selected from the catalog'; END IF;

  -- Append only: client input cannot replace or delete the original attachments.
  additions := CASE WHEN p_action = 'APPROVE' THEN COALESCE(p_data->'new_attachments','[]'::jsonb) ELSE '[]'::jsonb END;
  IF jsonb_typeof(additions) <> 'array' THEN RAISE EXCEPTION 'New attachments must be an array'; END IF;
  IF jsonb_array_length(additions) > 3 THEN RAISE EXCEPTION 'At most 3 new attachments can be added per review'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(additions) a WHERE
    jsonb_typeof(a) <> 'object' OR COALESCE(a->>'url','') NOT LIKE 'https://%'
    OR COALESCE(trim(a->>'file_name'),'') = ''
    OR COALESCE(a->>'storage_path','') NOT LIKE 'reqflow_attachments:' || p_user::text || '/%') THEN
    RAISE EXCEPTION 'Invalid review attachment';
  END IF;
  r.attachments := COALESCE(r.attachments,'[]'::jsonb) || additions;

  SELECT c.id INTO category FROM categories c WHERE lower(COALESCE(to_jsonb(c)->>'category_name',to_jsonb(c)->>'name')) = lower(r.category_name) LIMIT 1;
  IF category IS NULL THEN RAISE EXCEPTION 'Category must exist in the categories table'; END IF;
  reviewer := CASE WHEN r.type = 'RESTOCK' THEN NULL ELSE resolve_cdl(category,r.created_by) END;
  corrected := CASE WHEN r.type = 'RESTOCK' THEN 'RESTOCK'::requirement_type
    WHEN r.is_generic OR r.label_id IS NOT NULL THEN 'NEW_VARIETY'::requirement_type ELSE 'NEW_LABEL'::requirement_type END;

  release_to_supply := r.type = 'RESTOCK' OR (p_action = 'APPROVE' AND COALESCE(reviewer = p_user,false));
  IF release_to_supply THEN assignee := resolve_supply_owner(products,r.label_id,r.category_name,r.is_generic); END IF;

  IF p_action = 'REOPEN' THEN
    INSERT INTO requirements(type,status,label_name,label_id,is_generic,category_id,category_name,
      expiry_date,notes,remarks,qty_required,expected_price,attachments,created_by,updated_by,
      parent_requirement_id,submitted_at,assigned_to_user_id,assigned_date)
    VALUES('RESTOCK','OPEN',r.label_name,r.label_id,false,category,r.category_name,r.expiry_date,
      r.notes,r.remarks,r.qty_required,r.expected_price,r.attachments,r.created_by,p_user,r.id,now(),
      assignee,CASE WHEN assignee IS NOT NULL THEN now() ELSE NULL END) RETURNING id INTO new_id;
    INSERT INTO requirement_products(requirement_id,product_id,product_name,notes)
      SELECT new_id,NULLIF(p->>'product_id',''),p->>'product_name',p->>'notes' FROM jsonb_array_elements(products) p;
    INSERT INTO status_update_log(requirement_id,changed_by,change_type,new_value) VALUES(new_id,p_user,'STATUS_CHANGE','OPEN');
    RETURN jsonb_build_object('id',new_id,'type','RESTOCK','status','OPEN','assigned_to_user_id',assignee,'notify_user_id',assignee,'creator_id',r.created_by);
  END IF;

  UPDATE requirements SET type = corrected, is_generic = r.is_generic,
    label_name = NULLIF(trim(r.label_name),''), label_id = r.label_id,
    category_id = category, category_name = r.category_name, expiry_date = r.expiry_date,
    qty_required = r.qty_required, expected_price = r.expected_price, remarks = r.remarks, attachments = r.attachments,
    cdl_user_id = reviewer, submitted_at = COALESCE(submitted_at,now()),
    status = (CASE WHEN release_to_supply THEN 'OPEN' ELSE 'PENDING_CDL_REVIEW' END)::requirement_status,
    reviewed_at = CASE WHEN p_action = 'APPROVE' AND release_to_supply THEN now() ELSE NULL END,
    assigned_to_user_id = assignee, assigned_date = CASE WHEN assignee IS NOT NULL THEN now() ELSE NULL END,
    updated_by = p_user WHERE id = r.id;
  DELETE FROM requirement_products WHERE requirement_id = r.id;
  INSERT INTO requirement_products(requirement_id,product_id,product_name,notes)
    SELECT r.id,NULLIF(p->>'product_id',''),p->>'product_name',p->>'notes' FROM jsonb_array_elements(products) p;

  IF p_action = 'APPROVE' THEN
    r.type := corrected;
    IF before_row->>'cdl_user_id' IS DISTINCT FROM reviewer::text THEN
      INSERT INTO status_update_log(requirement_id,changed_by,change_type,old_value,new_value)
        VALUES(r.id,p_user,'FIELD_UPDATE',jsonb_build_object('cdl_user_id',before_row->'cdl_user_id')::text,jsonb_build_object('cdl_user_id',reviewer)::text);
    END IF;
    FOREACH field IN ARRAY ARRAY['type','is_generic','label_name','label_id','category_name','expiry_date','qty_required','expected_price','remarks','attachments'] LOOP
      IF before_row->field IS DISTINCT FROM to_jsonb(r)->field THEN
        INSERT INTO status_update_log(requirement_id,changed_by,change_type,old_value,new_value)
          VALUES(r.id,p_user,'FIELD_UPDATE',jsonb_build_object(field,before_row->field)::text,jsonb_build_object(field,to_jsonb(r)->field)::text);
      END IF;
    END LOOP;
    IF before_products IS DISTINCT FROM products THEN
      INSERT INTO status_update_log(requirement_id,changed_by,change_type,old_value,new_value)
        VALUES(r.id,p_user,'FIELD_UPDATE',before_products::text,products::text);
    END IF;
  END IF;
  IF p_data->'extracted_data' IS NOT NULL AND p_data->>'model_used' IS NOT NULL THEN
    INSERT INTO ai_extractions(requirement_id,extracted_data,model_used) VALUES(r.id,p_data->'extracted_data',p_data->>'model_used');
  END IF;
  RETURN jsonb_build_object('id',r.id,'type',corrected,'corrected_type',corrected,'status',CASE WHEN release_to_supply THEN 'OPEN' ELSE 'PENDING_CDL_REVIEW' END,
    'assigned_to_user_id',assignee,'notify_user_id',CASE WHEN release_to_supply THEN assignee ELSE reviewer END,'creator_id',r.created_by);
END $$;

REVOKE ALL ON FUNCTION resolve_cdl(UUID,BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION cdl_requirement_action(UUID,BIGINT,TEXT,JSONB,TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION resolve_cdl(UUID,BIGINT) TO service_role;
GRANT EXECUTE ON FUNCTION cdl_requirement_action(UUID,BIGINT,TEXT,JSONB,TIMESTAMPTZ) TO service_role;
REVOKE ALL ON FUNCTION resolve_supply_owner(JSONB,TEXT,TEXT,BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION resolve_supply_owner(JSONB,TEXT,TEXT,BOOLEAN) TO service_role;
