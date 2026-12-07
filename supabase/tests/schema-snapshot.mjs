// Isolated canonical-schema validation; never connects to Supabase.
// PGLITE_MODULE may point to an external @electric-sql/pglite/dist/index.js.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const modulePath = process.env.PGLITE_MODULE ?? '@electric-sql/pglite';
const { PGlite } = await import(modulePath);
const { pg_trgm } = await import(new URL('./contrib/pg_trgm.js', import.meta.resolve(modulePath)));
const db = new PGlite({ extensions: { pg_trgm } });

try {
  // Supabase supplies these roles. pg_cron isn't available in embedded PostgreSQL;
  // only its scheduler is stubbed; the real cron SQL functions execute unchanged.
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA cron;
    CREATE TABLE cron.job(jobname text primary key,schedule text,command text);
    CREATE FUNCTION cron.schedule(jobname text,schedule text,command text) RETURNS bigint
    LANGUAGE sql AS $$ INSERT INTO cron.job VALUES($1,$2,$3); SELECT 1::bigint $$;
  `);
  const snapshot = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  await db.exec(snapshot.replace('CREATE EXTENSION IF NOT EXISTS pg_cron;', '-- pg_cron scheduler shim installed above'));
  const tables = ['users','categories','cdl_assignments','category_buyer_defaults','requirements',
    'requirement_products','status_update_log','ai_extractions','mapped_products','brand_product_data','push_subscriptions'];
  for (const table of tables) assert.ok((await db.query('SELECT to_regclass($1) AS name', [table])).rows[0].name, `${table} exists`);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM cron.job')).rows[0].count, 2);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM categories')).rows[0].count, 0, 'No dummy taxonomy');
  const columns = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='cdl_assignments'")).rows.map(row => row.column_name);
  assert.ok(columns.includes('cdl_name') && columns.includes('darkstore_name'));
  assert.equal((await db.query("SELECT has_function_privilege('anon','cdl_requirement_action(uuid,bigint,text,jsonb,timestamptz)','EXECUTE') AS allowed")).rows[0].allowed, false);
  const signatures=['cdl_requirement_action(uuid,bigint,text,jsonb,timestamptz)','resolve_supply_owner(jsonb,text,text,boolean)','refresh_pending_cdl_assignments()','auto_close_stale_requirements()'];
  const normalize=sql=>sql.replace(/--[^\n]*/g,'').replace(/\s+/g,'');
  const definition = async signature => normalize((await db.query('SELECT pg_get_functiondef($1::regprocedure) AS sql',[signature])).rows[0].sql);
  const canonical = await Promise.all(signatures.map(definition));
  const directRestockUpdate = await readFile(new URL('../restock-direct-release.sql', import.meta.url), 'utf8');
  await db.exec(directRestockUpdate);
  await db.exec(directRestockUpdate);
  assert.deepEqual(await Promise.all(signatures.map(definition)), canonical, 'Canonical workflow functions match the latest incremental migration');
  assert.equal((await db.query("SELECT has_function_privilege('anon','resolve_supply_owner(jsonb,text,text,boolean)','EXECUTE') AS allowed")).rows[0].allowed,false);

  await db.exec(`
    INSERT INTO users(id,name,role,darkstore_id,"isCDL") VALUES
      (1,'Trader','bijnisTrader','21',false),(2,'CDL','bijnisBuyer',null,true),(3,'Supply','bijnisBuyer',null,false);
    INSERT INTO categories(category_name,supercategory_id,supercategory_name) VALUES('Slippers',1,'Footwear');
    INSERT INTO cdl_assignments VALUES('21','1',2,'CDL','Test store');
    INSERT INTO category_buyer_defaults VALUES('Slippers',3);
  `);
  const id = (await db.query("INSERT INTO requirements(type,label_name,category_name,expiry_date,qty_required,expected_price,created_by) VALUES('NEW_LABEL','As typed','Slippers',CURRENT_DATE+10,'20',100,1) RETURNING id")).rows[0].id;
  await db.query("SELECT cdl_requirement_action($1,1,'SUBMIT','{}')", [id]);
  let row = (await db.query('SELECT *, updated_at::text AS stamp FROM requirements WHERE id=$1', [id])).rows[0];
  assert.equal(row.status, 'PENDING_CDL_REVIEW'); assert.equal(row.cdl_user_id, 2); assert.equal(row.assigned_to_user_id, null);
  const attachment = { url: 'https://example.com/remarks.pdf', file_name: 'remarks.pdf', storage_path: 'reqflow_attachments:2/123-remarks.pdf' };
  await db.query("SELECT cdl_requirement_action($1,2,'APPROVE',$2::jsonb,$3::timestamptz)", [id, JSON.stringify({ new_attachments: [attachment] }), row.stamp]);
  row = (await db.query('SELECT * FROM requirements WHERE id=$1', [id])).rows[0];
  assert.equal(row.status, 'OPEN'); assert.equal(row.assigned_to_user_id, 3); assert.deepEqual(row.attachments, [attachment]);
  await db.query('SELECT append_comment($1,$2::jsonb)', [id, JSON.stringify({ userId: 1, name: 'Trader', comment: 'Hello', date: new Date().toISOString() })]);
  assert.equal((await db.query('SELECT jsonb_array_length(comment_log) AS count FROM requirements WHERE id=$1', [id])).rows[0].count, 1);
  await db.exec('SELECT auto_close_stale_requirements(); SELECT auto_complete_review_requirements();');
  assert.equal((await db.query('SELECT status FROM requirements WHERE id=$1', [id])).rows[0].status, 'OPEN');
  await db.exec(`INSERT INTO brand_product_data(brand_name,brand_id,product_name,product_id,bijnis_buyer_id) VALUES('Brand','brand-1','Shoe','product-1','3');
    INSERT INTO categories(category_name,supercategory_id) VALUES('No CDL',9);`);
  const restock=(await db.query("INSERT INTO requirements(type,label_name,category_name,expiry_date,created_by,created_at) VALUES('RESTOCK','Brand','No CDL',CURRENT_DATE+10,1,now()-interval '90 days') RETURNING id")).rows[0].id;
  await db.query("SELECT cdl_requirement_action($1,1,'SUBMIT',$2::jsonb)",[restock,JSON.stringify({label_id:'brand-1',products:[{product_id:'product-1',product_name:'Shoe'}]})]);
  const direct=(await db.query('SELECT * FROM requirements WHERE id=$1',[restock])).rows[0];
  assert.equal(direct.status,'OPEN'); assert.equal(direct.assigned_to_user_id,3); assert.equal(direct.cdl_user_id,null); assert.equal(direct.reviewed_at,null);
  await db.exec('SELECT auto_close_stale_requirements()');
  assert.equal((await db.query('SELECT status FROM requirements WHERE id=$1',[restock])).rows[0].status,'OPEN');
  console.log('PASS: canonical schema installs cleanly, matches the latest migration, and supports direct RESTOCK, CDL approval, attachments, chat and cron.');
} finally { await db.close(); }
