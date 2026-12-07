-- Apply AFTER cdl-migration.sql and cdl-editor-update.sql, before deploying.
-- New/reopened RESTOCK releases directly to OPEN. NEW_LABEL/NEW_VARIETY retain CDL review.
-- No table alterations or backfill: existing requirements are not modified.
BEGIN;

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
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND role = 'bijnisBuyer' AND "isCDL") THEN RAISE EXCEPTION 'CDL permission required'; END IF;
    reviewer := resolve_cdl(r.category_id, r.created_by);
    IF COALESCE(r.cdl_user_id, reviewer, 0) <> p_user THEN RAISE EXCEPTION 'Requirement belongs to another CDL'; END IF;
    IF p_expected_updated_at IS NULL OR p_expected_updated_at <> r.updated_at THEN RAISE EXCEPTION 'Requirement changed. Refresh before reviewing'; END IF;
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
  IF (p_action = 'APPROVE' OR r.type = 'RESTOCK') AND r.expiry_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN RAISE EXCEPTION 'Expiry date must be today or later'; END IF;
  r.qty_required := COALESCE(p_data->>'qty_required',r.qty_required);
  IF p_data ? 'expected_price' THEN r.expected_price := (p_data->>'expected_price')::numeric; END IF;
  r.remarks := COALESCE(p_data->>'remarks',r.remarks);
  IF r.is_generic THEN r.label_id := NULL; END IF;
  IF r.type <> 'RESTOCK' AND ((NOT r.is_generic AND COALESCE(trim(r.label_name),'') = '') OR COALESCE(trim(r.qty_required),'') = '' OR COALESCE(r.expected_price,0) <= 0) THEN RAISE EXCEPTION 'Label, quantity and a positive expected price are required'; END IF;
  IF r.expiry_date IS NULL OR COALESCE(trim(r.category_name),'') = '' THEN RAISE EXCEPTION 'Category and expiry date are required'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(products) p WHERE COALESCE(trim(p->>'product_name'),'') = '') THEN RAISE EXCEPTION 'Product names cannot be empty'; END IF;
  IF r.type = 'RESTOCK' AND (r.label_id IS NULL OR jsonb_array_length(products) = 0) THEN RAISE EXCEPTION 'Restock requires a catalog label and products'; END IF;
  IF r.label_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM brand_product_data WHERE brand_id = r.label_id) THEN RAISE EXCEPTION 'Selected catalog label no longer exists'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(products) p WHERE NULLIF(p->>'product_id','') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM brand_product_data b WHERE b.product_id = p->>'product_id' AND (r.type <> 'RESTOCK' OR b.brand_id = r.label_id))) THEN RAISE EXCEPTION 'Selected catalog product is invalid or does not belong to the restock label'; END IF;
  IF r.type = 'RESTOCK' AND EXISTS (SELECT 1 FROM jsonb_array_elements(products) p WHERE NULLIF(p->>'product_id','') IS NULL) THEN RAISE EXCEPTION 'Restock products must be selected from the catalog'; END IF;

  additions := CASE WHEN p_action = 'APPROVE' THEN COALESCE(p_data->'new_attachments','[]'::jsonb) ELSE '[]'::jsonb END;
  IF jsonb_typeof(additions) <> 'array' THEN RAISE EXCEPTION 'New attachments must be an array'; END IF;
  IF jsonb_array_length(additions) > 3 THEN RAISE EXCEPTION 'At most 3 new attachments can be added per review'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(additions) a WHERE jsonb_typeof(a) <> 'object' OR COALESCE(a->>'url','') NOT LIKE 'https://%'
    OR COALESCE(trim(a->>'file_name'),'') = '' OR COALESCE(a->>'storage_path','') NOT LIKE 'reqflow_attachments:' || p_user::text || '/%') THEN RAISE EXCEPTION 'Invalid review attachment'; END IF;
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

  UPDATE requirements SET type = corrected, is_generic = r.is_generic, label_name = NULLIF(trim(r.label_name),''), label_id = r.label_id,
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
      INSERT INTO status_update_log(requirement_id,changed_by,change_type,old_value,new_value) VALUES(r.id,p_user,'FIELD_UPDATE',jsonb_build_object('cdl_user_id',before_row->'cdl_user_id')::text,jsonb_build_object('cdl_user_id',reviewer)::text);
    END IF;
    FOREACH field IN ARRAY ARRAY['type','is_generic','label_name','label_id','category_name','expiry_date','qty_required','expected_price','remarks','attachments'] LOOP
      IF before_row->field IS DISTINCT FROM to_jsonb(r)->field THEN
        INSERT INTO status_update_log(requirement_id,changed_by,change_type,old_value,new_value) VALUES(r.id,p_user,'FIELD_UPDATE',jsonb_build_object(field,before_row->field)::text,jsonb_build_object(field,to_jsonb(r)->field)::text);
      END IF;
    END LOOP;
    IF before_products IS DISTINCT FROM products THEN
      INSERT INTO status_update_log(requirement_id,changed_by,change_type,old_value,new_value) VALUES(r.id,p_user,'FIELD_UPDATE',before_products::text,products::text);
    END IF;
  END IF;
  IF p_data->'extracted_data' IS NOT NULL AND p_data->>'model_used' IS NOT NULL THEN
    INSERT INTO ai_extractions(requirement_id,extracted_data,model_used) VALUES(r.id,p_data->'extracted_data',p_data->>'model_used');
  END IF;
  RETURN jsonb_build_object('id',r.id,'type',corrected,'corrected_type',corrected,'status',CASE WHEN release_to_supply THEN 'OPEN' ELSE 'PENDING_CDL_REVIEW' END,
    'assigned_to_user_id',assignee,'notify_user_id',CASE WHEN release_to_supply THEN assignee ELSE reviewer END,'creator_id',r.created_by);
END $$;

CREATE OR REPLACE FUNCTION refresh_pending_cdl_assignments() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE requirements r SET cdl_user_id = resolve_cdl(r.category_id,r.created_by), updated_by = NULL
  WHERE r.type IN ('NEW_LABEL','NEW_VARIETY') AND r.status::text = 'PENDING_CDL_REVIEW'
    AND r.cdl_user_id IS DISTINCT FROM resolve_cdl(r.category_id,r.created_by);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION auto_close_stale_requirements() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE requirements SET status = 'AUTO_CLOSED', updated_by = NULL,
    comment_log = COALESCE(comment_log,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'userId',0,'name','System','comment','Automatically closed after 30 days in supply.','date',now()))
  WHERE status IN ('OPEN','IN_PROCESS') AND COALESCE(reviewed_at,submitted_at,created_at) < now() - interval '30 days';
END $$;

REVOKE ALL ON FUNCTION resolve_supply_owner(JSONB,TEXT,TEXT,BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION resolve_supply_owner(JSONB,TEXT,TEXT,BOOLEAN) TO service_role;
REVOKE ALL ON FUNCTION cdl_requirement_action(UUID,BIGINT,TEXT,JSONB,TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cdl_requirement_action(UUID,BIGINT,TEXT,JSONB,TIMESTAMPTZ) TO service_role;
COMMIT;
