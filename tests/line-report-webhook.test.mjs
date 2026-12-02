// Unit tests for api/line-report-webhook.mjs. LINE and Supabase are faked; no network.
import {test,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {POST,parseReport,verifyLineSignature,MESSAGES} from '../api/line-report-webhook.mjs';

const SECRET='test-only-line-report-channel-secret';
const USER='U'+'a'.repeat(32);
const GROUP='C'+'b'.repeat(32);
let calls;
let rpcResult;
let replyStatus;
let dbDown;

beforeEach(()=>{
  process.env.LINE_REPORT_CHANNEL_SECRET=SECRET;
  process.env.LINE_REPORT_CHANNEL_ACCESS_TOKEN='test-only-access-token';
  process.env.CASEMYP_SUPABASE_URL='https://vujcmmnnakqqjiejavfs.supabase.co';
  process.env.CASEMYP_SUPABASE_SECRET_KEY='sb_secret_test_only_key_123456789';
  calls=[];rpcResult={success:true,duplicate:false,status:'recorded',caseId:'2611001',actorName:'สมชาย',recordedAt:'02/12/2026 14:05'};
  replyStatus=200;dbDown=false;
  global.fetch=async(url,opts={})=>{
    const u=new URL(url);
    const body=opts.body?JSON.parse(opts.body):null;
    calls.push({host:u.host,path:u.pathname,method:opts.method||'GET',search:u.search,body,headers:opts.headers});
    if(u.host==='api.line.me')return new Response(replyStatus===200?'{}':'{"message":"Invalid reply token"}',{status:replyStatus});
    if(dbDown)throw new TypeError('fetch failed');
    if(u.pathname.endsWith('/rpc/casemyp_line_report_v1'))return Response.json(rpcResult);
    if(u.pathname.endsWith('/rpc/casemyp_line_report_register_v1'))return Response.json({status:'pending'});
    if(u.pathname.endsWith('/rpc/casemyp_line_report_seen_group_v1'))return new Response('',{status:204});
    if(u.pathname.endsWith('/line_report_groups'))return Response.json([]);
    if(u.pathname.endsWith('/line_report_events'))return new Response('',{status:204});
    return new Response('not found',{status:404});
  };
});

function sign(raw){return crypto.createHmac('sha256',SECRET).update(raw,'utf8').digest('base64');}
function event(text,source={type:'user',userId:USER},extra={}){
  return{type:'message',mode:'active',timestamp:Date.UTC(2026,11,2,7,5,0),webhookEventId:'01JTESTEVENT0000000000001',
    deliveryContext:{isRedelivery:false},replyToken:'reply-token-1',source,message:{type:'text',id:'1',text},...extra};
}
async function send(events,{signature}={}){
  const raw=JSON.stringify({destination:'Uxxxx',events});
  const request=new Request('https://example.test/api/line-report-webhook',{method:'POST',body:raw,
    headers:{'x-line-signature':signature??sign(raw),'content-type':'application/json'}});
  const response=await POST(request);
  return{status:response.status,body:await response.json()};
}
const replies=()=>calls.filter(c=>c.host==='api.line.me');
const rpcCalls=name=>calls.filter(c=>c.path.endsWith('/rpc/'+name));

test('1 valid report: saved through one RPC call and success reply has all fields',async()=>{
  const r=await send([event('2611001\nลูกค้าส่งเอกสารครบแล้ว รอไฟแนนซ์ตรวจสอบ')]);
  assert.equal(r.status,200);
  const [call]=rpcCalls('casemyp_line_report_v1');
  assert.deepEqual({...call.body},{p_event_id:'01JTESTEVENT0000000000001',p_event_at:'2026-12-02T07:05:00.000Z',
    p_is_redelivery:false,p_source_type:'user',p_line_user_id:USER,p_group_id:null,p_caseid:'2611001',
    p_report:'ลูกค้าส่งเอกสารครบแล้ว รอไฟแนนซ์ตรวจสอบ'});
  const [reply]=replies();
  assert.equal(reply.path,'/v2/bot/message/reply');
  assert.equal(reply.body.messages[0].text,'✅ บันทึก Report สำเร็จ\nรหัสเคส: 2611001\nReport: ลูกค้าส่งเอกสารครบแล้ว รอไฟแนนซ์ตรวจสอบ\nผู้ Report: สมชาย\nวันและเวลา: 02/12/2026 14:05');
  const mark=calls.find(c=>c.path.endsWith('/line_report_events'));
  assert.equal(mark.method,'PATCH');assert.equal(mark.body.reply_status,'sent');
});

test('server key is sent as apikey only when it is an sb_secret key',async()=>{
  await send([event('2611001\nทดสอบ')]);
  const [call]=rpcCalls('casemyp_line_report_v1');
  assert.equal(call.headers.apikey,'sb_secret_test_only_key_123456789');
  assert.equal(call.headers.Authorization,undefined);
});

test('2 case not found: tells the sender and never claims success',async()=>{
  rpcResult={success:false,duplicate:false,status:'case_not_found',caseId:'2699999'};
  await send([event('2699999\nทดสอบ')]);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.notFound('2699999'));
});

test('4 multi-line report keeps inner line breaks, trims edges, Thai digits in case id',async()=>{
  await send([event('๒๖๑๑๐๐๑  \n\n บรรทัดหนึ่ง\nบรรทัดสอง\n\nบรรทัดสี่  \n\n')]);
  assert.equal(rpcCalls('casemyp_line_report_v1')[0].body.p_report,'บรรทัดหนึ่ง\nบรรทัดสอง\n\nบรรทัดสี่');
  assert.equal(rpcCalls('casemyp_line_report_v1')[0].body.p_caseid,'2611001');
});

test('6 redelivered duplicate: answered from stored outcome, reply status not overwritten',async()=>{
  rpcResult={...rpcResult,duplicate:true};
  await send([event('2611001\nทดสอบ',undefined,{deliveryContext:{isRedelivery:true}})]);
  assert.equal(rpcCalls('casemyp_line_report_v1')[0].body.p_is_redelivery,true);
  assert.match(replies()[0].body.messages[0].text,/^✅/);
  assert.equal(calls.some(c=>c.path.endsWith('/line_report_events')),false);
});

test('7 message without case id in 1:1 chat: replies with usage example, no save',async()=>{
  await send([event('ลูกค้าส่งเอกสารครบแล้ว\nรอไฟแนนซ์')]);
  assert.equal(rpcCalls('casemyp_line_report_v1').length,0);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.usage);
  calls=[];await send([event('2611001')]);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.usage);
  calls=[];await send([event('261100\nสั้นไป')]);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.usage);
});

test('ordinary one-line chat is ignored silently',async()=>{
  await send([event('สวัสดีครับ')]);
  assert.equal(calls.length,0);
});

test('8 unauthorized LINE user and forbidden case get explicit refusals',async()=>{
  rpcResult={success:false,duplicate:false,status:'user_not_linked',caseId:'2611001'};
  await send([event('2611001\nทดสอบ')]);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.notLinked);
  calls=[];rpcResult={success:false,duplicate:false,status:'forbidden',caseId:'2611001'};
  await send([event('2611001\nทดสอบ')]);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.forbidden('2611001'));
});

test('9 group not allowed: recorded by RPC but bot stays silent',async()=>{
  rpcResult={success:false,duplicate:false,status:'group_not_allowed',caseId:'2611001'};
  await send([event('2611001\nทดสอบ',{type:'group',groupId:GROUP,userId:USER})]);
  assert.equal(rpcCalls('casemyp_line_report_v1')[0].body.p_group_id,GROUP);
  assert.equal(replies().length,0);
  calls=[];await send([event('ไม่มีเลขเคส\nแต่หลายบรรทัด',{type:'group',groupId:GROUP,userId:USER})]);
  assert.equal(replies().length,0);
  assert.equal(rpcCalls('casemyp_line_report_seen_group_v1').length,1);
});

test('10 database unreachable: failure reply, never success, webhook still acknowledged',async()=>{
  dbDown=true;
  const r=await send([event('2611001\nทดสอบ')]);
  assert.equal(r.status,200);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.failed);
});

test('database HTTP error or malformed RPC result is a failure reply',async()=>{
  global.fetch=(orig=>async(url,opts)=>new URL(url).pathname.includes('/rpc/')?new Response('{"message":"boom"}',{status:500}):orig(url,opts))(global.fetch);
  await send([event('2611001\nทดสอบ')]);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.failed);
});

test('missing database configuration is a failure reply',async()=>{
  delete process.env.CASEMYP_SUPABASE_SECRET_KEY;delete process.env.CASEMYP_SUPABASE_SERVICE_ROLE_KEY;
  await send([event('2611001\nทดสอบ')]);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.failed);
});

test('wrong Supabase project is refused (never writes another database)',async()=>{
  process.env.CASEMYP_SUPABASE_URL='https://lhmycnzarbcmweavhnxh.supabase.co';
  await send([event('2611001\nทดสอบ')]);
  assert.equal(calls.some(c=>c.host.includes('supabase')),false);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.failed);
});

test('11 invalid or missing signature: 401 and nothing processed',async()=>{
  const r=await send([event('2611001\nทดสอบ')],{signature:sign('other body')});
  assert.equal(r.status,401);assert.equal(calls.length,0);
  const r2=await send([event('2611001\nทดสอบ')],{signature:''});
  assert.equal(r2.status,401);assert.equal(calls.length,0);
  delete process.env.LINE_REPORT_CHANNEL_SECRET;
  const r3=await send([event('2611001\nทดสอบ')]);
  assert.equal(r3.status,503);assert.equal(calls.length,0);
});

test('signature is checked on the exact raw body bytes',()=>{
  const raw='{"events":[{"message":{"text":"ทดสอบ"}}]}';
  assert.equal(verifyLineSignature(raw,sign(raw),SECRET),true);
  assert.equal(verifyLineSignature(raw.replace('ทดสอบ','ทดสอบ '),sign(raw),SECRET),false);
});

test('13 reply fails after a successful save: save stays, reply failure is logged in the event',async()=>{
  replyStatus=400;
  const r=await send([event('2611001\nทดสอบ')]);
  assert.equal(r.status,200);
  assert.equal(rpcCalls('casemyp_line_report_v1').length,1);
  const mark=calls.find(c=>c.path.endsWith('/line_report_events'));
  assert.equal(mark.body.reply_status,'failed');assert.match(mark.body.reply_error,/HTTP 400/);
});

test('Push API is never used',async()=>{
  for(const status of ['recorded','case_not_found','forbidden','user_not_linked']){
    rpcResult={...rpcResult,status};await send([event('2611001\nทดสอบ')]);
  }
  assert.equal(calls.some(c=>c.host==='api.line.me'&&!c.path.endsWith('/message/reply')),false);
});

test('registration command creates a pending link and answers neutrally',async()=>{
  await send([event('ลงทะเบียน somchai')]);
  assert.deepEqual(rpcCalls('casemyp_line_report_register_v1')[0].body,{p_line_user_id:USER,p_username:'somchai'});
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.registerPending);
});

test('bot joining a group records it as pending; other event types ignored',async()=>{
  await send([{type:'join',timestamp:1,webhookEventId:'01JTESTJOIN000000000000001',replyToken:'x',source:{type:'group',groupId:GROUP}},
              {type:'follow',timestamp:1,webhookEventId:'01JTESTFOLLOW0000000000001',replyToken:'y',source:{type:'user',userId:USER}},
              event('2611001\nรูป',undefined,{message:{type:'image',id:'2'}})]);
  assert.equal(rpcCalls('casemyp_line_report_seen_group_v1').length,1);
  assert.equal(rpcCalls('casemyp_line_report_v1').length,0);
  assert.equal(replies().length,0);
});

test('one failing event does not stop later events in the same delivery',async()=>{
  let n=0;
  global.fetch=(orig=>async(url,opts)=>{if(new URL(url).pathname.endsWith('/rpc/casemyp_line_report_v1')&&n++===0)throw new TypeError('fetch failed');return orig(url,opts);})(global.fetch);
  await send([event('2611001\nหนึ่ง'),{...event('2611002\nสอง'),webhookEventId:'01JTESTEVENT0000000000002'}]);
  assert.equal(replies().length,2);
  assert.equal(replies()[0].body.messages[0].text,MESSAGES.failed);
  assert.match(replies()[1].body.messages[0].text,/^✅/);
});

test('parser limits and long reply preview',async()=>{
  assert.deepEqual(parseReport('2611001\n'+'ก'.repeat(5001)),{error:'too_long'});
  assert.equal(parseReport('สวัสดี'),null);
  await send([event('2611001\n'+'ข'.repeat(800))]);
  const text=replies()[0].body.messages[0].text;
  assert.ok(text.includes('ข'.repeat(500)+'…'));assert.ok(!text.includes('ข'.repeat(501)));
});

test('destination check: refuses a webhook addressed to another bot when configured',async()=>{
  process.env.LINE_REPORT_BOT_USER_ID='U'+'c'.repeat(32);
  try{
    const r=await send([event('2611001\nทดสอบ')]); // payload destination is 'Uxxxx'
    assert.equal(r.status,403);assert.equal(calls.length,0);
  }finally{delete process.env.LINE_REPORT_BOT_USER_ID;}
});

test('group success reply echoes at most 100 characters of the report',async()=>{
  await send([event('2611001\n'+'ค'.repeat(300),{type:'group',groupId:GROUP,userId:USER})]);
  const text=replies()[0].body.messages[0].text;
  assert.ok(text.includes('ค'.repeat(100)+'…'));assert.ok(!text.includes('ค'.repeat(101)));
});
