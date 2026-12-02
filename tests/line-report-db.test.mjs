// Integration test of supabase/production/20261202_line_report_v1.sql on a real,
// throwaway PostgreSQL. Skipped unless LINE_REPORT_TEST_DATABASE_URL is set.
// SAFETY: the database name must end with _line_report_test; its public schema is rebuilt.
import {test,before} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const DB=process.env.LINE_REPORT_TEST_DATABASE_URL||'';
const PSQL=process.env.LINE_REPORT_TEST_PSQL||'psql';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const skip=!DB?'LINE_REPORT_TEST_DATABASE_URL not set':false;
const U=n=>'U'+String(n).repeat(32);
const C=n=>'C'+String(n).repeat(32);
let seq=0;
const eid=()=>'01JDBTEST'+String(Date.now()).slice(-8)+String(++seq).padStart(6,'0');

function psql(args,input){
  return new Promise((resolve,reject)=>{
    const p=spawn(PSQL,['-X','-q','-v','ON_ERROR_STOP=1','-At','-d',DB,...args],{stdio:['pipe','pipe','pipe']});
    let out='',err='';
    p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>err+=d);
    // Windows psql writes CRLF; stored values are checked separately for CR.
    p.on('close',code=>code===0?resolve(out.replace(/\r\n/g,'\n').trim()):reject(new Error(err||('psql exit '+code))));
    p.stdin.end(input||'');
  });
}
const sql=s=>psql([],s);
const file=f=>psql(['-f',path.join(root,f)]);
const lit=v=>v===null||v===undefined?'null':"'"+String(v).replace(/'/g,"''")+"'";
function call({event=eid(),at='2026-12-02T07:05:00Z',redelivery=false,source='user',user=U(1),group=null,caseid,report},{wrapSleep=0}={}){
  const q=`select public.casemyp_line_report_v1(${lit(event)},${lit(at)}::timestamptz,${redelivery},${lit(source)},${lit(user)},${lit(group)},${lit(caseid)},${lit(report)})`;
  const body=wrapSleep
    ?`begin;\nset local role service_role;\n${q};\nselect pg_sleep(${wrapSleep});\ncommit;\n`
    :`set role service_role;\n${q};\n`;
  return sql(body).then(o=>JSON.parse(o.split('\n').find(l=>l.startsWith('{'))));
}
const one=async q=>(await sql(q));

before(async()=>{
  if(skip)return;
  const name=await sql('select current_database()');
  if(!name.endsWith('_line_report_test'))throw new Error('Refusing: database name must end with _line_report_test');
  await sql('drop schema if exists public cascade; drop schema if exists auth cascade; create schema public;');
  await file('tests/fixtures/line-report-db-fixture.sql');
  await file('supabase/staging/01_compatibility_schema.sql');
  await file('supabase/migrations/20260729_01_workflow_hardening.sql');
  await file('tests/fixtures/line-report-db-seed.sql');
  await file('supabase/production/20261202_line_report_v1.sql');
  // Re-running the migration must be safe (idempotent DDL).
  await file('supabase/production/20261202_line_report_v1.sql');
  await sql(`insert into public.line_report_links(line_user_id,userid,approved) values
    ('${U(1)}','T-S1',true),('${U(2)}','T-S2',true),('${U(3)}','T-ADMIN',true),('${U(4)}','T-OFF',true),('${U(5)}','T-S2',false);
    insert into public.line_report_groups(group_id,active) values ('${C(1)}',true);`);
});

test('1 valid report appends to the existing report with name/time and writes history',{skip},async()=>{
  const r=await call({caseid:'2612001',report:'ลูกค้าส่งเอกสารครบแล้ว รอไฟแนนซ์ตรวจสอบ'});
  assert.deepEqual(r,{success:true,duplicate:false,status:'recorded',caseId:'2612001',actorName:'เซลส์ทดสอบหนึ่ง',recordedAt:'02/12/2026 14:05'});
  assert.equal(await one("select report from cases where caseid='2612001'"),
    'รีพอร์ตเดิม\n\n[02/12/2026 14:05 เซลส์ทดสอบหนึ่ง via LINE] ลูกค้าส่งเอกสารครบแล้ว รอไฟแนนซ์ตรวจสอบ');
  assert.equal(await one("select version||'|'||updatedat||'|'||status||'|'||sales from cases where caseid='2612001'"),'2|02/12/2026 14:05:00|รอข้อมูล|เซลส์ทดสอบหนึ่ง');
  assert.equal(await one("select count(*) from history where caseid='2612001' and action='📝 LINE Report' and sales='เซลส์ทดสอบหนึ่ง'"),'1');
  assert.equal(await one("select count(*) from audit_log where table_name='cases' and record_key='2612001' and operation='UPDATE'"),'1');
  assert.equal(await one("select count(*) from cases where position(chr(13) in coalesce(report,''))>0"),'0');
});

test('2 unknown case and soft-deleted case: case_not_found, nothing written',{skip},async()=>{
  for(const caseid of ['2699999','2612099']){
    const r=await call({caseid,report:'x'});
    assert.equal(r.status,'case_not_found');assert.equal(r.success,false);
  }
  assert.equal(await one("select report from cases where caseid='2612099'"),'x');
});

test('3 previous-month and previous-year cases are found',{skip},async()=>{
  assert.equal((await call({user:U(2),caseid:'2611050',report:'เดือนก่อน'})).status,'recorded');
  assert.equal((await call({caseid:'2512001',report:'ปีก่อน'})).status,'recorded');
  assert.equal(await one("select report from cases where caseid='2611050'"),'[02/12/2026 14:05 เซลส์ทดสอบสอง via LINE] เดือนก่อน');
  assert.equal(await one("select report from cases where caseid='2512001'"),'[02/12/2026 14:05 เซลส์ทดสอบหนึ่ง via LINE] ปีก่อน');
});

test('4+5 multi-line and repeated reports on one case are all kept in order',{skip},async()=>{
  await call({user:U(3),caseid:'2611050',report:'บรรทัด 1\nบรรทัด 2',at:'2026-12-02T08:00:00Z'});
  await call({user:U(3),caseid:'2611050',report:'ครั้งที่สาม',at:'2026-12-02T09:30:00Z'});
  assert.equal(await one("select report from cases where caseid='2611050'"),
    '[02/12/2026 14:05 เซลส์ทดสอบสอง via LINE] เดือนก่อน\n\n[02/12/2026 15:00 แอดมินทดสอบ via LINE] บรรทัด 1\nบรรทัด 2\n\n[02/12/2026 16:30 แอดมินทดสอบ via LINE] ครั้งที่สาม');
});

test('6 same webhookEventId twice: second is a duplicate and writes nothing',{skip},async()=>{
  const event=eid();
  const before=await one("select version from cases where caseid='2612001'");
  assert.equal((await call({event,caseid:'2612001',report:'ซ้ำ'})).duplicate,false);
  const again=await call({event,redelivery:true,caseid:'2612001',report:'ซ้ำ'});
  assert.deepEqual({s:again.success,d:again.duplicate,st:again.status},{s:true,d:true,st:'recorded'});
  assert.equal(Number(await one("select version from cases where caseid='2612001'")),Number(before)+1);
  assert.equal(await one(`select count(*) from history where detail='LINE Report: ซ้ำ'`),'1');
});

test('8 permission rules match the existing gateway',{skip},async()=>{
  assert.equal((await call({user:U(2),caseid:'2612001',report:'ไม่ใช่เคสตัวเอง'})).status,'forbidden');
  assert.equal((await call({user:U(4),caseid:'2612001',report:'ลาออกแล้ว'})).status,'user_not_linked');
  assert.equal((await call({user:U(5),caseid:'2611050',report:'ยังไม่อนุมัติ'})).status,'user_not_linked');
  assert.equal((await call({user:U(9),caseid:'2611050',report:'ไม่รู้จัก'})).status,'user_not_linked');
  assert.equal((await call({user:U(3),caseid:'2612001',report:'แอดมินได้ทุกเคส'})).status,'recorded');
  assert.equal(await one("select count(*) from cases where report like '%ไม่ใช่เคสตัวเอง%' or report like '%ลาออกแล้ว%'"),'0');
});

test('9 unapproved group is refused and remembered as inactive; approved group works',{skip},async()=>{
  const r=await call({source:'group',group:C(2),caseid:'2612001',report:'กลุ่มแปลก'});
  assert.equal(r.status,'group_not_allowed');
  assert.equal(await one(`select active from line_report_groups where group_id='${C(2)}'`),'f');
  assert.equal((await call({source:'group',group:C(1),caseid:'2612001',report:'กลุ่มที่อนุญาต'})).status,'recorded');
});

test('every outcome is in the audit/event table',{skip},async()=>{
  const rows=await one("select string_agg(distinct status,',' order by status) from line_report_events");
  assert.equal(rows,'case_not_found,forbidden,group_not_allowed,recorded,user_not_linked');
});

test('invalid arguments raise and leave no event row (so LINE can retry)',{skip},async()=>{
  await assert.rejects(call({event:'bad id!',caseid:'2612001',report:'x'}));
  await assert.rejects(call({user:'Unot-a-line-id',caseid:'2612001',report:'x'}));
  assert.equal((await call({caseid:'26120011',report:'x'})).status,'invalid_format');
  assert.equal((await call({caseid:'2612001',report:'   '})).status,'invalid_format');
});

test('12 two employees report the same case at the same time: both kept, no lost update',{skip},async()=>{
  const v0=Number(await one("select version from cases where caseid='2612001'"));
  await Promise.all([
    call({user:U(1),caseid:'2612001',report:'พร้อมกัน-A'},{wrapSleep:1}),
    call({user:U(3),caseid:'2612001',report:'พร้อมกัน-B'},{wrapSleep:1})
  ]);
  const report=await one("select report from cases where caseid='2612001'");
  assert.ok(report.includes('พร้อมกัน-A')&&report.includes('พร้อมกัน-B'));
  assert.ok(report.startsWith('รีพอร์ตเดิม'));
  assert.equal(Number(await one("select version from cases where caseid='2612001'")),v0+2);
});

test('6b same event delivered twice concurrently: recorded exactly once',{skip},async()=>{
  const event=eid();
  const results=await Promise.all([
    call({event,caseid:'2612001',report:'แข่งกัน'},{wrapSleep:1}),
    call({event,caseid:'2612001',report:'แข่งกัน'},{wrapSleep:1})
  ]);
  assert.deepEqual(results.map(r=>r.duplicate).sort(),[false,true]);
  assert.ok(results.every(r=>r.success));
  assert.equal(await one("select count(*) from history where detail='LINE Report: แข่งกัน'"),'1');
  assert.equal((await one("select report from cases where caseid='2612001'")).split('แข่งกัน').length-1,1);
});

test('registration creates a pending link only for an active username, approval is admin-only',{skip},async()=>{
  const reg=(u,name)=>sql(`set role service_role; select public.casemyp_line_report_register_v1('${u}',${lit(name)});`).then(o=>JSON.parse(o));
  assert.deepEqual(await reg(U(6),'TEST_SALES1'),{status:'pending'});
  assert.deepEqual(await reg(U(7),'no_such_user'),{status:'pending'});
  assert.deepEqual(await reg(U(1),'test_sales2'),{status:'already_approved'});
  assert.equal(await one(`select userid||'|'||approved from line_report_links where line_user_id='${U(6)}'`),'T-S1|false');
  assert.equal(await one(`select count(*) from line_report_links where line_user_id='${U(7)}'`),'0');
  assert.equal(await one(`select userid from line_report_links where line_user_id='${U(1)}'`),'T-S1');
  assert.equal((await call({user:U(6),caseid:'2612001',report:'ยังรออนุมัติ'})).status,'user_not_linked');
});

test('browser roles cannot read the new tables or call the functions',{skip},async()=>{
  for(const role of ['anon','authenticated']){
    await assert.rejects(sql(`set role ${role}; select * from public.line_report_events;`),/permission denied/);
    await assert.rejects(sql(`set role ${role}; select public.casemyp_line_report_v1('x',now(),false,'user','u',null,'1','x');`),/permission denied/);
    await assert.rejects(sql(`set role ${role}; select public.casemyp_line_report_register_v1('${U(8)}','test_admin');`),/permission denied/);
  }
});

test('service_role cannot rewrite or delete recorded events',{skip},async()=>{
  await assert.rejects(sql("set role service_role; update public.line_report_events set status='recorded';"),/permission denied/);
  await assert.rejects(sql("set role service_role; delete from public.line_report_events;"),/permission denied/);
  await sql("set role service_role; update public.line_report_events set reply_status='sent' where false;");
});

test('if history cannot be written, nothing is saved and the event can be retried',{skip},async()=>{
  const event=eid();
  const before=await one("select version||'|'||coalesce(report,'') from cases where caseid='2612001'");
  await sql(`create function public._t_fail() returns trigger language plpgsql as $$begin raise exception 'history down'; end$$;
    create trigger _t_fail before insert on public.history for each row execute function public._t_fail();`);
  try{
    await assert.rejects(call({event,caseid:'2612001',report:'ไม่ควรถูกบันทึก'}),/history down/);
  }finally{
    await sql('drop trigger _t_fail on public.history; drop function public._t_fail();');
  }
  assert.equal(await one("select version||'|'||coalesce(report,'') from cases where caseid='2612001'"),before);
  assert.equal(await one(`select count(*) from line_report_events where webhook_event_id='${event}'`),'0');
  assert.equal((await call({event,caseid:'2612001',report:'ลองใหม่สำเร็จ'})).status,'recorded');
});

test('a link must point at an existing CaseMYP user (foreign key)',{skip},async()=>{
  await assert.rejects(sql(`insert into public.line_report_links(line_user_id,userid) values ('${U('d')}','NO-SUCH-USER')`),/foreign key/);
});

test('the reporting employee is identified in the audit trail',{skip},async()=>{
  const event=eid();
  await call({event,caseid:'2612001',report:'ตรวจผู้บันทึก'});
  assert.equal(await one(`select actor_userid||'|'||actor_name from line_report_events where webhook_event_id='${event}'`),'T-S1|เซลส์ทดสอบหนึ่ง');
  assert.equal(await one("select count(*) from audit_log where table_name='cases' and record_key='2612001' and new_data->>'report' like '%ตรวจผู้บันทึก%'"),'1');
});
