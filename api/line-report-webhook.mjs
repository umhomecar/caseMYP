// CaseMYP-New LINE Report webhook (dedicated LINE OA, separate from api/line-webhook.mjs).
// Employee message format:
//   2611001
//   report text (one or more lines)
// Server-only env: LINE_REPORT_CHANNEL_SECRET, LINE_REPORT_CHANNEL_ACCESS_TOKEN,
// CASEMYP_SUPABASE_URL, CASEMYP_SUPABASE_SECRET_KEY (or legacy service role key).
// Replies use the LINE Reply API only. The Push API is never called.
import crypto from 'node:crypto';

const PROJECT_URL='https://vujcmmnnakqqjiejavfs.supabase.co';
const MAX_REPORT=5000;
const REPLY_PREVIEW=500;
const GROUP_REPLY_PREVIEW=100; // groups: shorter echo, less personal data on screen
const THAI_DIGITS='๐๑๒๓๔๕๖๗๘๙';

export const MESSAGES={
  usage:'📋 รูปแบบการส่ง Report\nบรรทัดแรก: รหัสเคส 7 หลัก\nบรรทัดถัดไป: รายละเอียด Report\n\nตัวอย่าง\n2611001\nลูกค้าส่งเอกสารครบแล้ว รอไฟแนนซ์ตรวจสอบ',
  tooLong:'❌ Report ยาวเกิน '+MAX_REPORT+' ตัวอักษร กรุณาแบ่งส่งเป็นหลายข้อความ',
  notLinked:'🔒 LINE นี้ยังไม่ได้เชื่อมกับบัญชีพนักงาน CaseMYP\nส่งข้อความ "ลงทะเบียน ชื่อผู้ใช้" ในแชทส่วนตัวกับบัญชีนี้ แล้วแจ้งแอดมินอนุมัติ',
  registerPending:'📝 รับคำขอเชื่อมบัญชีแล้ว\nกรุณาแจ้งแอดมินให้อนุมัติ จากนั้นจึงส่ง Report ได้',
  registerDone:'✅ LINE นี้เชื่อมกับบัญชีพนักงานเรียบร้อยแล้ว ส่ง Report ได้เลย',
  failed:'❌ บันทึก Report ไม่สำเร็จ ระบบขัดข้องชั่วคราว\nข้อมูลยังไม่ถูกบันทึก กรุณาส่งใหม่อีกครั้ง',
  notFound:id=>'❌ ไม่พบเคส '+id+' ในระบบ\nกรุณาตรวจสอบรหัสเคสแล้วส่งใหม่',
  forbidden:id=>'🔒 คุณไม่มีสิทธิ์ Report เคส '+id+'\nหากต้องการ Report กรุณาแจ้งแอดมิน'
};

function json(data,status=200){
  return Response.json(data,{status,headers:{'cache-control':'no-store'}});
}

export function verifyLineSignature(rawBody,signature,secret){
  if(typeof rawBody!=='string'||!signature||!secret)return false;
  const expected=crypto.createHmac('sha256',secret).update(rawBody,'utf8').digest();
  let actual;
  try{actual=Buffer.from(String(signature),'base64');}catch{return false;}
  return actual.length===expected.length&&crypto.timingSafeEqual(actual,expected);
}

function toAsciiDigits(text){
  return String(text).replace(/[๐-๙]/g,d=>String(THAI_DIGITS.indexOf(d)));
}

// Returns {caseId, report} | {error:'usage'|'too_long'} | null (not a report attempt).
export function parseReport(text){
  const lines=String(text??'').replace(/\r\n?/g,'\n').split('\n');
  const first=toAsciiDigits(lines[0]||'').replace(/[\s​]+/g,'');
  const report=lines.slice(1).map(l=>l.replace(/\s+$/u,'')).join('\n').replace(/^\s*\n|\n\s*$/g,'').trim();
  if(/^[0-9]{7}$/.test(first)){
    if(!report)return{error:'usage'};
    if(report.length>MAX_REPORT)return{error:'too_long'};
    return{caseId:first,report};
  }
  // Something that looks like an attempt: starts with digits, or several lines.
  if(/^[0-9]/.test(first)||lines.filter(l=>l.trim()).length>=2)return{error:'usage'};
  return null;
}

function dbConfig(){
  const url=String(process.env.CASEMYP_SUPABASE_URL||'').trim().replace(/\/+$/,'');
  const key=String(process.env.CASEMYP_SUPABASE_SECRET_KEY||process.env.CASEMYP_SUPABASE_SERVICE_ROLE_KEY||'').trim();
  if(url!==PROJECT_URL||key.length<24){
    const error=new Error('LINE report database is not configured');
    error.code='db_not_configured';
    throw error;
  }
  return{url,key};
}

function dbHeaders(key){
  const headers={apikey:key,Accept:'application/json','Content-Type':'application/json'};
  if(!key.startsWith('sb_secret_'))headers.Authorization='Bearer '+key;
  return headers;
}

async function rpc(name,args){
  const {url,key}=dbConfig();
  const response=await fetch(url+'/rest/v1/rpc/'+name,{method:'POST',headers:dbHeaders(key),body:JSON.stringify(args)});
  const text=await response.text();
  if(!response.ok){
    const error=new Error('Supabase RPC '+name+' failed: HTTP '+response.status);
    error.status=response.status;
    throw error;
  }
  return text?JSON.parse(text):null;
}

async function markReply(eventId,status,detail){
  try{
    const {url,key}=dbConfig();
    const endpoint=new URL(url+'/rest/v1/line_report_events');
    endpoint.searchParams.set('webhook_event_id','eq.'+eventId);
    await fetch(endpoint,{method:'PATCH',headers:{...dbHeaders(key),Prefer:'return=minimal'},
      body:JSON.stringify({reply_status:status,reply_error:detail?String(detail).slice(0,300):null})});
  }catch(error){
    console.error('LINE report reply status not saved',error?.message||error);
  }
}

export async function replyLine(replyToken,text){
  const token=String(process.env.LINE_REPORT_CHANNEL_ACCESS_TOKEN||'').trim();
  if(!token||!replyToken)return{ok:false,detail:'reply not configured'};
  try{
    const response=await fetch('https://api.line.me/v2/bot/message/reply',{
      method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({replyToken,messages:[{type:'text',text:String(text).slice(0,4900)}]})
    });
    if(response.ok)return{ok:true};
    const detail='HTTP '+response.status+' '+String(await response.text().catch(()=>'')).slice(0,200);
    console.error('LINE report reply failed',detail);
    return{ok:false,detail};
  }catch(error){
    console.error('LINE report reply request failed',error?.message||error);
    return{ok:false,detail:String(error?.message||error)};
  }
}

function clip(text,max){
  const s=String(text||'');
  return s.length>max?s.slice(0,max)+'…':s;
}

export function successMessage(result,report,inGroup=false){
  return '✅ บันทึก Report สำเร็จ\nรหัสเคส: '+result.caseId+'\nReport: '+clip(report,inGroup?GROUP_REPLY_PREVIEW:REPLY_PREVIEW)
    +'\nผู้ Report: '+result.actorName+'\nวันและเวลา: '+result.recordedAt;
}

function messageFor(result,parsed,inGroup){
  switch(result?.status){
    case 'recorded':return successMessage(result,parsed.report,inGroup);
    case 'case_not_found':return MESSAGES.notFound(parsed.caseId);
    case 'forbidden':return MESSAGES.forbidden(parsed.caseId);
    case 'user_not_linked':return MESSAGES.notLinked;
    case 'invalid_format':return MESSAGES.usage;
    case 'group_not_allowed':return null; // stay silent in groups that are not approved
    default:return MESSAGES.failed;
  }
}

async function handleMessage(event){
  const source=event.source||{};
  const sourceType=source.type;
  if(sourceType!=='user'&&sourceType!=='group')return;
  const lineUserId=String(source.userId||'');
  const eventId=String(event.webhookEventId||'');
  const text=String(event.message?.text||'');

  if(sourceType==='user'){
    const register=text.trim().match(/^ลงทะเบียน\s+([A-Za-z0-9._@-]{1,80})$/u);
    if(register){
      let message=MESSAGES.failed;
      try{
        const r=await rpc('casemyp_line_report_register_v1',{p_line_user_id:lineUserId,p_username:register[1]});
        message=r?.status==='already_approved'?MESSAGES.registerDone:MESSAGES.registerPending;
      }catch(error){console.error('LINE report register failed',error?.message||error);}
      await replyLine(event.replyToken,message);
      return;
    }
  }

  const parsed=parseReport(text);
  if(!parsed)return;
  if(parsed.error){
    // Avoid answering in a group that has not been approved; just remember it.
    if(sourceType==='group'){
      try{await rpc('casemyp_line_report_seen_group_v1',{p_group_id:String(source.groupId||'')});}
      catch(error){console.error('LINE report group record failed',error?.message||error);}
      if(!await groupLooksApproved(source.groupId))return;
    }
    await replyLine(event.replyToken,parsed.error==='too_long'?MESSAGES.tooLong:MESSAGES.usage);
    return;
  }

  let result;
  try{
    result=await rpc('casemyp_line_report_v1',{
      p_event_id:eventId,
      p_event_at:new Date(Number(event.timestamp)||Date.now()).toISOString(),
      p_is_redelivery:Boolean(event.deliveryContext?.isRedelivery),
      p_source_type:sourceType,
      p_line_user_id:lineUserId,
      p_group_id:sourceType==='group'?String(source.groupId||''):null,
      p_caseid:parsed.caseId,
      p_report:parsed.report
    });
  }catch(error){
    console.error('LINE report save failed',error?.code||'',error?.status||'',error?.message||error);
    await replyLine(event.replyToken,MESSAGES.failed);
    return;
  }
  if(!result||typeof result.status!=='string'){
    await replyLine(event.replyToken,MESSAGES.failed);
    return;
  }
  const message=messageFor(result,parsed,sourceType==='group');
  if(!message){await markReply(eventId,'skipped');return;}
  const reply=await replyLine(event.replyToken,message);
  if(!result.duplicate)await markReply(eventId,reply.ok?'sent':'failed',reply.detail);
}

async function groupLooksApproved(groupId){
  try{
    const {url,key}=dbConfig();
    const endpoint=new URL(url+'/rest/v1/line_report_groups');
    endpoint.searchParams.set('select','group_id');
    endpoint.searchParams.set('group_id','eq.'+String(groupId||''));
    endpoint.searchParams.set('active','is.true');
    const response=await fetch(endpoint,{headers:dbHeaders(key)});
    if(!response.ok)return false;
    const rows=await response.json();
    return Array.isArray(rows)&&rows.length>0;
  }catch{return false;}
}

async function handleEvent(event){
  if(event?.type==='join'&&event?.source?.type==='group'){
    await rpc('casemyp_line_report_seen_group_v1',{p_group_id:String(event.source.groupId||'')});
    return;
  }
  if(event?.type!=='message'||event?.message?.type!=='text')return;
  await handleMessage(event);
}

export async function POST(request){
  const secret=String(process.env.LINE_REPORT_CHANNEL_SECRET||'').trim();
  if(!secret)return json({success:false,error:'LINE report webhook is not configured'},503);
  const rawBody=await request.text();
  if(!verifyLineSignature(rawBody,request.headers.get('x-line-signature')||'',secret)){
    return json({success:false,error:'Invalid LINE signature'},401);
  }
  let payload;
  try{payload=JSON.parse(rawBody||'{}');}
  catch{return json({success:false,error:'Invalid JSON body'},400);}
  // Optional: bot user ID of the Report OA (LINE Developers > Basic settings > Your user ID).
  const destination=String(process.env.LINE_REPORT_BOT_USER_ID||'').trim();
  if(destination&&payload?.destination!==destination){
    return json({success:false,error:'Unexpected destination'},403);
  }
  const events=Array.isArray(payload?.events)?payload.events.slice(0,100):[];
  for(const event of events){
    try{await handleEvent(event);}
    catch(error){console.error('LINE report event failed',error?.message||error);}
  }
  // Always acknowledge a verified delivery; every failure was answered to the sender.
  return json({success:true,events:events.length});
}
