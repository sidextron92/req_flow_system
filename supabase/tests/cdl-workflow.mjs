// Isolated PostgreSQL integration checks. Never connects to Supabase.
// Install @electric-sql/pglite outside the workspace and set PGLITE_MODULE
// to its dist/index.js, or install it locally as an optional test dependency.
const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { parseBulkReviewRequest, processBulkReview } from '../../lib/cdl-bulk.ts';

const db = new PGlite();
await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TYPE requirement_type AS ENUM ('RESTOCK','NEW_LABEL','NEW_VARIETY');
CREATE TYPE requirement_status AS ENUM ('DRAFT','OPEN','IN_PROCESS','REVIEW_FOR_COMPLETION','COMPLETED','INCOMPLETE','PARTIALLY_COMPLETE','CANNOT_BE_DONE','AUTO_CLOSED','AUTO_COMPLETED');
CREATE TYPE status_change_type AS ENUM ('STATUS_CHANGE','ASSIGNMENT_CHANGE','FIELD_UPDATE','CATEGORY_CHANGE');
CREATE TABLE users(id bigint primary key, name text, role text not null, darkstore_id text);
CREATE TABLE categories(id uuid primary key default gen_random_uuid(),category_name text,supercategory_id int);
CREATE TABLE requirements(id uuid primary key default gen_random_uuid(),type requirement_type not null,status requirement_status default 'DRAFT',
label_name text,label_id text,is_generic boolean default false,category_id uuid references categories,category_name text,expiry_date date,
notes text,remarks text,qty_required text,expected_price numeric,attachments jsonb default '[]',comment_log jsonb default '[]',
created_by bigint references users,updated_by bigint references users,parent_requirement_id uuid references requirements,
products_suggested_count int default 0,assigned_to_user_id bigint references users,assigned_date timestamptz,
created_at timestamptz default now(),updated_at timestamptz default now());
CREATE TABLE requirement_products(id uuid default gen_random_uuid(),requirement_id uuid references requirements,product_id text,product_name text,notes text);
CREATE TABLE status_update_log(id uuid default gen_random_uuid(),requirement_id uuid,changed_by bigint,change_type status_change_type,old_value text,new_value text not null,changed_at timestamptz default now());
CREATE TABLE brand_product_data(brand_id text,brand_name text,product_id text,product_name text,bijnis_buyer_id text,supply_tl_id text);
CREATE TABLE category_buyer_defaults(category_name text primary key,user_id bigint references users);
CREATE TABLE ai_extractions(requirement_id uuid,extracted_data jsonb,model_used text);
CREATE FUNCTION stamp() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at=clock_timestamp(); RETURN NEW; END $$;
CREATE TRIGGER stamp BEFORE UPDATE ON requirements FOR EACH ROW EXECUTE FUNCTION stamp();
CREATE FUNCTION audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.status IS DISTINCT FROM NEW.status THEN INSERT INTO status_update_log(requirement_id,changed_by,change_type,old_value,new_value) VALUES(NEW.id,NEW.updated_by,'STATUS_CHANGE',OLD.status::text,NEW.status::text); END IF;
 RETURN NEW; END $$;
CREATE TRIGGER audit AFTER UPDATE ON requirements FOR EACH ROW EXECUTE FUNCTION audit();
`);
const migration = await readFile(new URL('../cdl-migration.sql', import.meta.url),'utf8');
await db.exec(migration);
await db.exec(migration); // Migration must also be safe to re-run.
const editorUpdate = await readFile(new URL('../cdl-editor-update.sql', import.meta.url),'utf8');
await db.exec(editorUpdate);
await db.exec(editorUpdate);
const directRestockUpdate = await readFile(new URL('../restock-direct-release.sql', import.meta.url),'utf8');
await db.exec(directRestockUpdate);
await db.exec(directRestockUpdate);
await db.exec(`
INSERT INTO users VALUES (1,'Trader','bijnisTrader','21',false),(2,'CDL','bijnisBuyer',null,true),(3,'Other CDL','bijnisBuyer',null,true),(4,'Supply','bijnisBuyer',null,false);
INSERT INTO categories(category_name,supercategory_id) VALUES ('Slippers',1),('Shirts',2),('Unmapped',3);
INSERT INTO cdl_assignments VALUES ('21','1',2),('21','2',3);
INSERT INTO brand_product_data VALUES ('b1','Brand','p1','Shoe','4','3');
INSERT INTO category_buyer_defaults VALUES ('Slippers',4),('Shirts',3);
`);
let checks=0;
async function draft(overrides={}) {
 const { rows } = await db.query(`INSERT INTO requirements(type,created_by,label_name,category_name,expiry_date,qty_required,expected_price,is_generic)
 VALUES($1,1,'Typed Brand',$2,CURRENT_DATE+10,'20',100,$3) RETURNING id`,[overrides.type??'NEW_LABEL',overrides.category??'Slippers',overrides.generic??false]);
 return rows[0].id;
}
async function row(id) {return (await db.query('SELECT *, updated_at::text AS stamp FROM requirements WHERE id=$1',[id])).rows[0];}
async function action(id,user,act,data={},stamp=null) {
 return (await db.query('SELECT cdl_requirement_action($1,$2,$3,$4::jsonb,$5::timestamptz) AS result',[id,user,act,JSON.stringify(data),stamp])).rows[0].result;
}
async function fails(fn,pattern) {await assert.rejects(fn,pattern); checks++;}
const id=await draft();
await fails(()=>action(id,3,'SUBMIT'),/creator/);
assert.equal((await action(id,1,'SUBMIT')).status,'PENDING_CDL_REVIEW'); checks++;
assert.equal((await row(id)).cdl_user_id,2); assert.equal((await row(id)).assigned_to_user_id,null); checks++;
await fails(async()=>action(id,3,'APPROVE',{},(await row(id)).stamp),/another CDL/);
const pending=await row(id);
await db.query("UPDATE requirements SET comment_log='[]' WHERE id=$1",[id]);
await fails(()=>action(id,2,'APPROVE',{},pending.stamp),/changed/);
const approved=await action(id,2,'APPROVE',{label_id:'b1',qty_required:'50',products:[{product_name:'Shoe',product_id:'p1',notes:null}]},(await row(id)).stamp);
assert.equal(approved.status,'OPEN'); assert.equal((await row(id)).assigned_to_user_id,4); checks++;
assert.equal((await db.query("SELECT count(*)::int AS n FROM status_update_log WHERE requirement_id=$1 AND change_type='FIELD_UPDATE'",[id])).rows[0].n>=2,true); checks++;
await fails(()=>action(id,2,'REJECT',{reason:'late'},pending.stamp),/no longer/);
const reject=await draft(); await action(reject,1,'SUBMIT');
await fails(async()=>action(reject,2,'REJECT',{reason:''},(await row(reject)).stamp),/reason/);
await action(reject,2,'REJECT',{reason:'Irrelevant'},(await row(reject)).stamp);
assert.equal((await row(reject)).status,'CDL_REJECTED'); checks++;
const transfer=await draft(); await action(transfer,1,'SUBMIT');
assert.equal((await action(transfer,2,'APPROVE',{category_name:'Shirts'},(await row(transfer)).stamp)).status,'PENDING_CDL_REVIEW');
assert.equal((await row(transfer)).cdl_user_id,3); assert.equal((await row(transfer)).assigned_to_user_id,null); checks++;
await action(transfer,3,'APPROVE',{},(await row(transfer)).stamp); assert.equal((await row(transfer)).status,'OPEN'); checks++;
const unallocated=await draft({category:'Unmapped'}); await action(unallocated,1,'SUBMIT');
assert.equal((await row(unallocated)).cdl_user_id,null); checks++;
await db.exec("INSERT INTO cdl_assignments VALUES ('21','3',2)");
assert.equal((await row(unallocated)).cdl_user_id,2); checks++;
await fails(()=>db.exec("INSERT INTO cdl_assignments VALUES ('22','3',4)"),/isCDL/);
await fails(()=>db.exec('UPDATE users SET "isCDL"=true WHERE id=1'),/check constraint/);
const generic=await draft({type:'NEW_VARIETY',generic:true}); await action(generic,1,'SUBMIT');
await db.exec("UPDATE category_buyer_defaults SET user_id=3 WHERE category_name='Slippers'");
await action(generic,2,'APPROVE',{label_id:'b1',products:[{product_name:'Shoe',product_id:'p1'}]},(await row(generic)).stamp);
assert.equal((await row(generic)).assigned_to_user_id,3); assert.equal((await row(generic)).label_id,null); checks++;
const restock=await draft({type:'RESTOCK'});
await fails(()=>action(restock,1,'SUBMIT',{label_id:'b1',products:[{product_name:'Invalid',product_id:'bad'}]}),/invalid/);
assert.equal((await row(restock)).status,'DRAFT'); checks++;
await fails(()=>action(restock,1,'SUBMIT',{label_id:'b1',products:[]}),/catalog label and products/);
await fails(()=>action(restock,1,'SUBMIT',{label_id:'b1',expiry_date:'2000-01-01',products:[{product_name:'Shoe',product_id:'p1'}]}),/today or later/);
const releasedRestock=await action(restock,1,'SUBMIT',{label_id:'b1',products:[{product_name:'Shoe',product_id:'p1'}]});
assert.equal(releasedRestock.status,'OPEN'); assert.equal(releasedRestock.type,'RESTOCK'); assert.equal(releasedRestock.notify_user_id,4);
assert.equal((await row(restock)).assigned_to_user_id,4); assert.equal((await row(restock)).cdl_user_id,null);
assert.equal((await row(restock)).reviewed_at,null); assert.ok((await row(restock)).submitted_at); checks++;
await fails(async()=>action(restock,2,'APPROVE',{},(await row(restock)).stamp),/do not require CDL/);
await fails(async()=>action(restock,2,'REJECT',{reason:'No'},(await row(restock)).stamp),/do not require CDL/);
await db.query("UPDATE requirements SET status='INCOMPLETE' WHERE id=$1",[id]);
const clone=await action(id,1,'REOPEN',{expiry_date:'2030-01-01'});
assert.equal((await row(clone.id)).status,'PENDING_CDL_REVIEW'); assert.equal((await row(clone.id)).assigned_to_user_id,null); assert.equal((await row(clone.id)).parent_requirement_id,id); checks++;
assert.equal((await db.query('SELECT count(*)::int n FROM requirement_products WHERE requirement_id=$1',[clone.id])).rows[0].n,1); checks++;
await db.query("UPDATE requirements SET created_at=now()-interval '60 days' WHERE id IN ($1,$2,$3)",[clone.id,reject,generic]);
await db.exec('SELECT auto_close_stale_requirements(); SELECT auto_complete_review_requirements();');
assert.equal((await row(clone.id)).status,'PENDING_CDL_REVIEW'); assert.equal((await row(reject)).status,'CDL_REJECTED'); assert.equal((await row(generic)).status,'OPEN'); checks++;
await db.query("UPDATE requirements SET reviewed_at=now()-interval '31 days' WHERE id=$1",[generic]);
await db.exec('SELECT auto_close_stale_requirements()'); assert.equal((await row(generic)).status,'AUTO_CLOSED'); checks++;
await db.query("UPDATE requirements SET status='REVIEW_FOR_COMPLETION' WHERE id=$1",[transfer]);
await db.query("UPDATE status_update_log SET changed_at=now()-interval '11 days' WHERE requirement_id=$1 AND new_value='REVIEW_FOR_COMPLETION'",[transfer]);
await db.exec('SELECT auto_complete_review_requirements()'); assert.equal((await row(transfer)).status,'AUTO_COMPLETED'); checks++;
// The editor can toggle Generic only for New Variety and retains audit history.
const toggled = await draft({type:'NEW_VARIETY'}); await action(toggled,1,'SUBMIT',{label_id:'b1'});
await action(toggled,2,'APPROVE',{is_generic:true,label_id:'b1',products:[{product_name:'Shoe',product_id:'p1'}]},(await row(toggled)).stamp);
assert.equal((await row(toggled)).is_generic,true); assert.equal((await row(toggled)).label_id,null);
assert.equal((await row(toggled)).assigned_to_user_id,3); checks++;
const wrongGeneric=await draft(); await action(wrongGeneric,1,'SUBMIT');
await fails(async()=>action(wrongGeneric,2,'APPROVE',{is_generic:true},(await row(wrongGeneric)).stamp),/Only New Variety/);
const backdated=await draft(); await action(backdated,1,'SUBMIT');
await fails(async()=>action(backdated,2,'APPROVE',{expiry_date:'2000-01-01'},(await row(backdated)).stamp),/today or later/);
assert.equal((await row(backdated)).status,'PENDING_CDL_REVIEW'); checks++;
const today=(await db.query("SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS day")).rows[0].day;
await action(backdated,2,'APPROVE',{expiry_date:today},(await row(backdated)).stamp);
assert.equal((await row(backdated)).status,'OPEN'); checks++;
const files=await draft(); await action(files,1,'SUBMIT');
const original=[{url:'https://example.com/original.jpg',file_name:'original.jpg',storage_path:'original.jpg'}];
await db.query('UPDATE requirements SET attachments=$2::jsonb WHERE id=$1',[files,JSON.stringify(original)]);
const added={url:'https://example.com/new.pdf',file_name:'new.pdf',storage_path:'reqflow_attachments:2/new.pdf'};
await action(files,2,'APPROVE',{new_attachments:[added],remarks:'Original remarks\n\nCDL voice remarks'},(await row(files)).stamp);
assert.deepEqual((await row(files)).attachments,[...original,added]);
assert.equal((await row(files)).remarks,'Original remarks\n\nCDL voice remarks'); checks++;
assert.ok((await db.query("SELECT count(*)::int n FROM status_update_log WHERE requirement_id=$1 AND change_type='FIELD_UPDATE' AND new_value LIKE '%attachments%'",[files])).rows[0].n>0); checks++;
const invalidFiles=await draft(); await action(invalidFiles,1,'SUBMIT');
await fails(async()=>action(invalidFiles,2,'APPROVE',{new_attachments:[{...added,storage_path:'reqflow_attachments:3/new.pdf'}]},(await row(invalidFiles)).stamp),/Invalid review attachment/);
assert.equal((await row(invalidFiles)).status,'PENDING_CDL_REVIEW'); checks++;
const off=await draft({type:'NEW_VARIETY',generic:true}); await action(off,1,'SUBMIT');
await action(off,2,'APPROVE',{is_generic:false,label_id:'b1',products:[{product_name:'Shoe',product_id:'p1'}]},(await row(off)).stamp);
assert.equal((await row(off)).is_generic,false); assert.equal((await row(off)).assigned_to_user_id,4); checks++;
// Exercise the actual bulk orchestrator against the existing transactional RPC.
const bulkProduct=await draft(); await action(bulkProduct,1,'SUBMIT',{label_id:'b1',products:[{product_name:'Shoe',product_id:'p1'}]});
const bulkGeneric=await draft({type:'NEW_VARIETY',generic:true}); await action(bulkGeneric,1,'SUBMIT');
const bulkExpired=await draft(); await action(bulkExpired,1,'SUBMIT');
await db.query("UPDATE requirements SET expiry_date='2000-01-01' WHERE id=$1",[bulkExpired]);
const bulkOther=await draft({category:'Shirts'}); await action(bulkOther,1,'SUBMIT');
const bulkPorts={
  getReviewer:async cdlId=>({data:(await db.query('SELECT role,"isCDL" FROM users WHERE id=$1',[cdlId])).rows[0]??null,error:null}),
  getRequirements:async ids=>({data:(await db.query('SELECT id,type,cdl_user_id,status,created_by,category_name,updated_at::text AS updated_at FROM requirements WHERE id=ANY($1::uuid[])',[ids])).rows,error:null}),
  getCategories:async(cdlId,creatorId)=>(await db.query(`SELECT c.category_name AS name FROM categories c
    JOIN cdl_assignments m ON m.supercategory_id=c.supercategory_id::text
    JOIN users u ON u.darkstore_id=m.warehouse_id WHERE m.cdl_user_id=$1 AND u.id=$2`,[cdlId,creatorId])).rows,
  review:async(id,user,act,data,stamp)=>{
    try{return {data:await action(id,user,act,data,stamp),error:null};}
    catch(error){return {data:null,error:{message:error.message,code:error.code}};}
  },
};
const bulk=await processBulkReview(parseBulkReviewRequest({cdlId:2,action:'APPROVE',requirementIds:[bulkProduct,bulkGeneric,bulkExpired,bulkOther,'00000000-0000-0000-0000-000000000000']}),bulkPorts);
assert.equal(bulk.response.summary.succeeded,2); assert.equal(bulk.response.summary.failed,3);
assert.equal(bulk.response.results[0].assignedToUserId,4); assert.equal(bulk.response.results[1].assignedToUserId,3);
assert.deepEqual(bulk.response.results.slice(2).map(result=>result.code),['VALIDATION_FAILED','CDL_MISMATCH','NOT_FOUND']);
assert.equal((await row(bulkExpired)).status,'PENDING_CDL_REVIEW'); assert.equal((await row(bulkExpired)).reviewed_at,null);
assert.equal(bulk.notifications.length,2); checks++;
const bulkReject=await draft(); await action(bulkReject,1,'SUBMIT');
const rejectedBulk=await processBulkReview(parseBulkReviewRequest({cdlId:2,action:'REJECT',reason:'Shared bulk rejection reason',requirementIds:[bulkReject,bulkOther]}),bulkPorts);
assert.equal(rejectedBulk.response.summary.succeeded,1); assert.equal(rejectedBulk.response.summary.failed,1);
assert.equal((await row(bulkReject)).cdl_rejection_reason,'Shared bulk rejection reason');
assert.equal((await row(bulkOther)).status,'PENDING_CDL_REVIEW');
assert.ok((await db.query("SELECT count(*)::int n FROM status_update_log WHERE requirement_id=$1 AND new_value='CDL_REJECTED' AND changed_by=2",[bulkReject])).rows[0].n>0); checks++;
// Direct RESTOCK routing must not depend on a CDL mapping, and must use the same fallbacks.
await db.exec(`INSERT INTO categories(category_name,supercategory_id) VALUES ('No CDL',9);
  INSERT INTO brand_product_data VALUES ('b2','Label fallback','p2','Product 2','dirty-id','3'),
    ('b3','Category fallback','p3','Product 3','dirty-id','dirty-id'),
    ('b4','Unassigned','p4','Product 4',null,null);`);
for(const [label,product,category,owner] of [['b1','p1','No CDL',4],['b2','p2','Slippers',3],['b3','p3','Slippers',3],['b4','p4','No CDL',null]]) {
  const requirement=await draft({type:'RESTOCK',category});
  const result=await action(requirement,1,'SUBMIT',{label_id:label,expiry_date:today,products:[{product_name:product,product_id:product}]});
  assert.equal(result.status,'OPEN'); assert.equal(result.assigned_to_user_id,owner);
  assert.equal((await row(requirement)).cdl_user_id,null); assert.equal((await row(requirement)).reviewed_at,null); checks++;
}
const mismatch=await draft({type:'RESTOCK'});
await fails(()=>action(mismatch,1,'SUBMIT',{label_id:'b2',products:[{product_name:'Shoe',product_id:'p1'}]}),/does not belong/);
await fails(()=>action(mismatch,1,'SUBMIT',{type:'NEW_LABEL',label_id:'b1',products:[{product_name:'Shoe',product_id:'p1'}]}),/does not match draft/);
await fails(()=>action(mismatch,3,'SUBMIT',{label_id:'b1',products:[{product_name:'Shoe',product_id:'p1'}]}),/creator/);
await fails(()=>action(mismatch,1,'SUBMIT',{is_generic:true,label_id:'b1',products:[{product_name:'Shoe',product_id:'p1'}]}),/Generic flag/);
// Reopened RESTOCK is an OPEN clone, re-routes supply, preserves content, and never edits the parent.
await db.query(`UPDATE requirements SET status='INCOMPLETE',assigned_to_user_id=2,cdl_user_id=2,
  reviewed_at=now()-interval '60 days',attachments=$2::jsonb,comment_log='[{"comment":"old chat"}]' WHERE id=$1`,[restock,JSON.stringify(original)]);
const parentRestock=await row(restock);
const clonedRestock=await action(restock,1,'REOPEN',{expiry_date:'2030-01-01'});
const reopened=await row(clonedRestock.id);
assert.equal(reopened.status,'OPEN'); assert.equal(reopened.type,'RESTOCK'); assert.equal(reopened.assigned_to_user_id,4);
assert.equal(reopened.cdl_user_id,null); assert.equal(reopened.reviewed_at,null); assert.equal(reopened.parent_requirement_id,restock);
assert.deepEqual(reopened.attachments,original); assert.deepEqual(reopened.comment_log,[]);
assert.deepEqual(await row(restock),parentRestock);
await db.exec(directRestockUpdate);
assert.deepEqual(await row(restock),parentRestock); // Reapplying the policy never backfills old records.
assert.equal((await db.query('SELECT product_id FROM requirement_products WHERE requirement_id=$1',[reopened.id])).rows[0].product_id,'p1'); checks++;
await fails(()=>action(restock,3,'REOPEN',{expiry_date:'2030-01-01'}),/not allowed/);
await fails(()=>action(restock,1,'REOPEN',{expiry_date:'2000-01-01'}),/future deadline/);
const cloneCount=(await db.query('SELECT count(*)::int n FROM requirements WHERE parent_requirement_id=$1',[restock])).rows[0].n;
await db.query("UPDATE requirement_products SET product_id='removed-from-catalog' WHERE requirement_id=$1",[restock]);
await fails(()=>action(restock,1,'REOPEN',{expiry_date:'2030-01-01'}),/invalid/);
assert.equal((await db.query('SELECT count(*)::int n FROM requirements WHERE parent_requirement_id=$1',[restock])).rows[0].n,cloneCount); checks++;
// RESTOCK's supply window starts at submitted_at, not its old draft creation time.
await db.query("UPDATE requirements SET created_at=now()-interval '90 days' WHERE id=$1",[reopened.id]);
await db.exec('SELECT auto_close_stale_requirements()'); assert.equal((await row(reopened.id)).status,'OPEN'); checks++;
await db.query("UPDATE requirements SET submitted_at=now()-interval '31 days' WHERE id=$1",[reopened.id]);
await db.exec('SELECT auto_close_stale_requirements()'); assert.equal((await row(reopened.id)).status,'AUTO_CLOSED'); checks++;
const restockBatch=await processBulkReview(parseBulkReviewRequest({cdlId:2,action:'APPROVE',requirementIds:[reopened.id]}),bulkPorts);
assert.equal(restockBatch.response.results[0].code,'REVIEW_NOT_REQUIRED'); assert.equal(restockBatch.notifications.length,0); checks++;
console.log(`PASS: ${checks} CDL workflow, bulk review, editor, permissions, transactional rollback, routing, audit, reopen and cron checks`);
await db.close();
