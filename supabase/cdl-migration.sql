-- CDL rollout migration. Run this separately from schema.sql in Supabase SQL Editor.
-- Then run cdl-editor-update.sql and restock-direct-release.sql, in that order.
-- Existing supply-stage requirements are retained as legacy records.
ALTER TYPE requirement_status ADD VALUE IF NOT EXISTS 'PENDING_CDL_REVIEW';
ALTER TYPE requirement_status ADD VALUE IF NOT EXISTS 'CDL_REJECTED';

ALTER TABLE users ADD COLUMN IF NOT EXISTS "isCDL" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_cdl_role_check;
ALTER TABLE users ADD CONSTRAINT users_cdl_role_check CHECK (NOT "isCDL" OR role = 'bijnisBuyer');

CREATE TABLE IF NOT EXISTS cdl_assignments (
  warehouse_id TEXT NOT NULL,
  supercategory_id TEXT NOT NULL,
  cdl_user_id BIGINT NOT NULL REFERENCES users(id),
  PRIMARY KEY (warehouse_id, supercategory_id)
);
ALTER TABLE cdl_assignments ENABLE ROW LEVEL SECURITY;

ALTER TABLE requirements ADD COLUMN IF NOT EXISTS cdl_user_id BIGINT REFERENCES users(id);
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS cdl_rejection_reason TEXT;
CREATE INDEX IF NOT EXISTS idx_requirements_cdl ON requirements(cdl_user_id, status);

-- Supports the common names of the existing supercategory ID column without changing it.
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
DROP TRIGGER IF EXISTS cdl_mapping_eligibility ON cdl_assignments;
CREATE TRIGGER cdl_mapping_eligibility BEFORE INSERT OR UPDATE ON cdl_assignments
FOR EACH ROW EXECUTE FUNCTION check_cdl_mapping();

-- Shared transactional entry point: SUBMIT, REOPEN, APPROVE and REJECT.
CREATE OR REPLACE FUNCTION cdl_requirement_action(
  p_id UUID, p_user BIGINT, p_action TEXT, p_data JSONB DEFAULT '{}'::jsonb,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  r requirements%ROWTYPE;
  before_row JSONB;
  before_products JSONB;
  products JSONB;
  category UUID;
  reviewer BIGINT;
  assignee BIGINT;
  candidate TEXT;
  new_id UUID;
  corrected requirement_type;
  field TEXT;
BEGIN
  SELECT * INTO r FROM requirements WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Requirement not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN RAISE EXCEPTION 'User not found'; END IF;

  IF p_action = 'REOPEN' THEN
    IF r.created_by <> p_user OR r.status::text NOT IN ('INCOMPLETE','CANNOT_BE_DONE','AUTO_CLOSED') THEN
      RAISE EXCEPTION 'Reopening is not allowed';
    END IF;
    IF (p_data->>'expiry_date')::date IS NULL OR (p_data->>'expiry_date')::date < CURRENT_DATE THEN
      RAISE EXCEPTION 'A new current or future deadline is required';
    END IF;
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
    RETURN jsonb_build_object('id',new_id,'status','PENDING_CDL_REVIEW','notify_user_id',reviewer);
  END IF;

  IF p_action = 'SUBMIT' THEN
    IF r.created_by <> p_user OR r.status::text <> 'DRAFT' THEN RAISE EXCEPTION 'Only the creator can submit a draft'; END IF;
    IF p_data ? 'type' AND p_data->>'type' <> r.type::text THEN RAISE EXCEPTION 'Requirement type does not match draft'; END IF;
    IF p_data ? 'is_generic' AND (p_data->>'is_generic')::boolean <> r.is_generic THEN RAISE EXCEPTION 'Generic flag does not match draft'; END IF;
  ELSIF p_action IN ('APPROVE','REJECT') THEN
    IF r.status::text <> 'PENDING_CDL_REVIEW' THEN RAISE EXCEPTION 'Requirement is no longer pending review'; END IF;
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND role = 'bijnisBuyer' AND "isCDL") THEN
      RAISE EXCEPTION 'CDL permission required';
    END IF;
    -- A mapped CDL can claim a previously unallocated item once mapping is corrected.
    reviewer := resolve_cdl(r.category_id, r.created_by);
    IF COALESCE(r.cdl_user_id, reviewer, 0) <> p_user THEN RAISE EXCEPTION 'Requirement belongs to another CDL'; END IF;
    IF p_expected_updated_at IS NULL OR p_expected_updated_at <> r.updated_at THEN
      RAISE EXCEPTION 'Requirement changed. Refresh before reviewing';
    END IF;
    IF p_action = 'REJECT' THEN
      IF COALESCE(trim(p_data->>'reason'),'') = '' THEN RAISE EXCEPTION 'Rejection reason is required'; END IF;
      UPDATE requirements SET status = 'CDL_REJECTED', cdl_user_id = p_user,
        reviewed_at = now(), cdl_rejection_reason = trim(p_data->>'reason'), updated_by = p_user WHERE id = r.id;
      RETURN jsonb_build_object('id',r.id,'status','CDL_REJECTED','notify_user_id',r.created_by);
    END IF;
  ELSE RAISE EXCEPTION 'Unknown action';
  END IF;

  before_row := to_jsonb(r);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',product_id,'product_name',product_name,'notes',notes) ORDER BY id),'[]')
    INTO before_products FROM requirement_products WHERE requirement_id = r.id;
  products := COALESCE(p_data->'products', before_products);
  IF jsonb_typeof(products) <> 'array' THEN RAISE EXCEPTION 'Products must be an array'; END IF;
  r.label_name := COALESCE(p_data->>'label_name',r.label_name);
  IF p_data ? 'label_id' THEN r.label_id := NULLIF(p_data->>'label_id',''); END IF;
  r.category_name := COALESCE(p_data->>'category_name',r.category_name);
  r.expiry_date := COALESCE((p_data->>'expiry_date')::date,r.expiry_date);
  r.qty_required := COALESCE(p_data->>'qty_required',r.qty_required);
  IF p_data ? 'expected_price' THEN r.expected_price := (p_data->>'expected_price')::numeric; END IF;
  r.remarks := COALESCE(p_data->>'remarks',r.remarks);
  IF r.is_generic THEN r.label_id := NULL; END IF;
  IF r.type <> 'RESTOCK' AND (
    (NOT r.is_generic AND COALESCE(trim(r.label_name),'') = '') OR
    COALESCE(trim(r.qty_required),'') = '' OR COALESCE(r.expected_price,0) <= 0
  ) THEN RAISE EXCEPTION 'Label, quantity and a positive expected price are required'; END IF;
  IF r.expiry_date IS NULL OR COALESCE(trim(r.category_name),'') = '' THEN RAISE EXCEPTION 'Category and deadline are required'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(products) p WHERE COALESCE(trim(p->>'product_name'),'') = '') THEN
    RAISE EXCEPTION 'Product names cannot be empty';
  END IF;
  IF r.type = 'RESTOCK' AND (r.label_id IS NULL OR jsonb_array_length(products) = 0) THEN
    RAISE EXCEPTION 'Restock requires a catalog label and products';
  END IF;
  IF r.label_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM brand_product_data WHERE brand_id = r.label_id) THEN
    RAISE EXCEPTION 'Selected catalog label no longer exists';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(products) p WHERE NULLIF(p->>'product_id','') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM brand_product_data b WHERE b.product_id = p->>'product_id'
      AND (r.type <> 'RESTOCK' OR b.brand_id = r.label_id))) THEN
    RAISE EXCEPTION 'Selected catalog product is invalid or does not belong to the restock label';
  END IF;
  IF r.type = 'RESTOCK' AND EXISTS (SELECT 1 FROM jsonb_array_elements(products) p WHERE NULLIF(p->>'product_id','') IS NULL) THEN
    RAISE EXCEPTION 'Restock products must be selected from the catalog';
  END IF;
  SELECT c.id INTO category FROM categories c WHERE lower(COALESCE(to_jsonb(c)->>'category_name',to_jsonb(c)->>'name')) = lower(r.category_name) LIMIT 1;
  IF category IS NULL THEN RAISE EXCEPTION 'Category must exist in the categories table'; END IF;
  reviewer := resolve_cdl(category, r.created_by);
  corrected := CASE WHEN r.type = 'RESTOCK' THEN 'RESTOCK'::requirement_type
    WHEN r.is_generic OR r.label_id IS NOT NULL THEN 'NEW_VARIETY'::requirement_type ELSE 'NEW_LABEL'::requirement_type END;

  IF p_action = 'APPROVE' AND reviewer = p_user THEN
    -- Catalog assignment is always derived server-side from final catalog IDs.
    IF NOT r.is_generic THEN
      SELECT u.id INTO assignee FROM jsonb_array_elements(products) p
        JOIN brand_product_data b ON b.product_id = p->>'product_id'
        JOIN users u ON u.id::text = b.bijnis_buyer_id
        ORDER BY u.id LIMIT 1;
      IF assignee IS NULL AND r.label_id IS NOT NULL THEN
        SELECT u.id INTO assignee FROM brand_product_data b JOIN users u ON u.id::text = b.supply_tl_id
          WHERE b.brand_id = r.label_id ORDER BY u.id LIMIT 1;
      END IF;
    END IF;
    IF assignee IS NULL THEN SELECT user_id INTO assignee FROM category_buyer_defaults WHERE category_name = r.category_name; END IF;
  END IF;

  UPDATE requirements SET type = corrected, label_name = NULLIF(trim(r.label_name),''), label_id = r.label_id,
    category_id = category, category_name = r.category_name, expiry_date = r.expiry_date,
    qty_required = r.qty_required, expected_price = r.expected_price, remarks = r.remarks,
    cdl_user_id = reviewer, submitted_at = COALESCE(submitted_at,now()),
    status = (CASE WHEN p_action = 'APPROVE' AND reviewer = p_user THEN 'OPEN' ELSE 'PENDING_CDL_REVIEW' END)::requirement_status,
    reviewed_at = CASE WHEN p_action = 'APPROVE' AND reviewer = p_user THEN now() ELSE NULL END,
    assigned_to_user_id = assignee, assigned_date = CASE WHEN assignee IS NOT NULL THEN now() ELSE NULL END,
    updated_by = p_user WHERE id = r.id;
  DELETE FROM requirement_products WHERE requirement_id = r.id;
  INSERT INTO requirement_products(requirement_id,product_id,product_name,notes)
    SELECT r.id,NULLIF(p->>'product_id',''),p->>'product_name',p->>'notes' FROM jsonb_array_elements(products) p;

  IF p_action = 'APPROVE' THEN
    IF before_row->>'cdl_user_id' IS DISTINCT FROM reviewer::text THEN
      INSERT INTO status_update_log(requirement_id,changed_by,change_type,old_value,new_value)
        VALUES(r.id,p_user,'FIELD_UPDATE',jsonb_build_object('cdl_user_id',before_row->'cdl_user_id')::text,
          jsonb_build_object('cdl_user_id',reviewer)::text);
    END IF;
    FOREACH field IN ARRAY ARRAY['label_name','label_id','category_name','expiry_date','qty_required','expected_price','remarks'] LOOP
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
  RETURN jsonb_build_object('id',r.id,'corrected_type',corrected,
    'status',CASE WHEN p_action = 'APPROVE' AND reviewer = p_user THEN 'OPEN' ELSE 'PENDING_CDL_REVIEW' END,
    'notify_user_id',CASE WHEN p_action = 'APPROVE' AND reviewer = p_user THEN assignee ELSE reviewer END,
    'creator_id',r.created_by);
END $$;

-- Mapping edits immediately route pending work, including previously unallocated items.
CREATE OR REPLACE FUNCTION refresh_pending_cdl_assignments() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE requirements r SET cdl_user_id = resolve_cdl(r.category_id,r.created_by), updated_by = NULL
  WHERE r.status::text = 'PENDING_CDL_REVIEW'
    AND r.cdl_user_id IS DISTINCT FROM resolve_cdl(r.category_id,r.created_by);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS refresh_cdl_mapping ON cdl_assignments;
CREATE TRIGGER refresh_cdl_mapping AFTER INSERT OR UPDATE OR DELETE ON cdl_assignments
FOR EACH STATEMENT EXECUTE FUNCTION refresh_pending_cdl_assignments();
DROP TRIGGER IF EXISTS refresh_cdl_eligibility ON users;
CREATE TRIGGER refresh_cdl_eligibility AFTER UPDATE OF "isCDL", role ON users
FOR EACH STATEMENT EXECUTE FUNCTION refresh_pending_cdl_assignments();

-- These RPCs are server-only; the app uses the service-role client.
REVOKE ALL ON FUNCTION resolve_cdl(UUID,BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION cdl_requirement_action(UUID,BIGINT,TEXT,JSONB,TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION resolve_cdl(UUID,BIGINT) TO service_role;
GRANT EXECUTE ON FUNCTION cdl_requirement_action(UUID,BIGINT,TEXT,JSONB,TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION auto_close_stale_requirements() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE requirements SET status = 'AUTO_CLOSED', updated_by = NULL,
    comment_log = COALESCE(comment_log,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'userId',0,'name','System','comment','Automatically closed after 30 days in supply.','date',now()))
  WHERE status IN ('OPEN','IN_PROCESS') AND COALESCE(reviewed_at,created_at) < now() - interval '30 days';
END $$;

CREATE OR REPLACE FUNCTION auto_complete_review_requirements() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE requirements r SET status = 'AUTO_COMPLETED', updated_by = NULL,
    comment_log = COALESCE(comment_log,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'userId',0,'name','System','comment','Automatically completed after 10 days in Review for Completion with no action.','date',now()))
  WHERE r.status = 'REVIEW_FOR_COMPLETION' AND (
    SELECT max(changed_at) FROM status_update_log WHERE requirement_id = r.id
      AND change_type = 'STATUS_CHANGE' AND new_value = 'REVIEW_FOR_COMPLETION'
  ) < now() - interval '10 days';
END $$;

-- Setup after migration (replace IDs with your own):
-- UPDATE users SET "isCDL" = true WHERE id = 1531168135 AND role = 'bijnisBuyer';
-- INSERT INTO cdl_assignments(warehouse_id,supercategory_id,cdl_user_id) VALUES ('21','1',1531168135);
