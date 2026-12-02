-- CaseMYP-New: LINE Report V1 (additive only).
-- Target: Supabase project vujcmmnnakqqjiejavfs ONLY. Never run on the old project.
-- Creates three server-only tables and three service_role-only functions.
-- Does not drop, rename or rewrite existing tables, columns, triggers, policies or rows.
-- Existing cases.report text is only ever appended to, never replaced.
-- Case status, sales assignment, notifications and Discord routing are never touched.

begin;

-- 1) LINE accounts allowed to report, linked to an existing CaseMYP user.
--    A row is created as a pending request from LINE; an admin approves it.
create table if not exists public.line_report_links (
  line_user_id text primary key,
  userid text not null references public.users(userid) on update cascade on delete cascade,
  requested_username text not null default '',
  approved boolean not null default false,
  approved_by text,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint line_report_links_line_user_id_check
    check (line_user_id ~ '^U[0-9A-Fa-f]{32}$')
);
create unique index if not exists line_report_links_one_approved_per_user
  on public.line_report_links (userid) where approved;

-- 2) LINE groups allowed to report. Unknown groups are recorded inactive.
create table if not exists public.line_report_groups (
  group_id text primary key,
  active boolean not null default false,
  note text not null default '',
  first_seen_at timestamptz not null default now(),
  approved_by text,
  approved_at timestamptz,
  constraint line_report_groups_group_id_check
    check (group_id ~ '^C[0-9A-Fa-f]{32}$')
);

-- 3) Idempotency + audit trail: one row per LINE webhookEventId, any outcome.
create table if not exists public.line_report_events (
  webhook_event_id text primary key,
  received_at timestamptz not null default now(),
  event_at timestamptz not null,
  is_redelivery boolean not null default false,
  source_type text not null,
  line_user_id text not null,
  group_id text,
  caseid text,
  report_text text,
  actor_userid text,
  actor_name text,
  status text not null,
  history_recorded boolean not null default false,
  reply_status text,
  reply_error text,
  constraint line_report_events_id_check
    check (webhook_event_id ~ '^[0-9A-Za-z]{10,64}$'),
  constraint line_report_events_source_check
    check (source_type in ('user','group')),
  constraint line_report_events_status_check
    check (status in ('recorded','case_not_found','forbidden','user_not_linked',
                      'group_not_allowed','invalid_format')),
  constraint line_report_events_reply_check
    check (reply_status is null or reply_status in ('sent','failed','skipped'))
);
create index if not exists line_report_events_case_idx
  on public.line_report_events (caseid, event_at desc);
create index if not exists line_report_events_user_idx
  on public.line_report_events (line_user_id, event_at desc);

alter table public.line_report_links enable row level security;
alter table public.line_report_groups enable row level security;
alter table public.line_report_events enable row level security;
revoke all on table public.line_report_links from public, anon, authenticated;
revoke all on table public.line_report_groups from public, anon, authenticated;
revoke all on table public.line_report_events from public, anon, authenticated;
grant select, insert, update on table public.line_report_links to service_role;
grant select, insert, update on table public.line_report_groups to service_role;
-- Events are append-only except the reply outcome columns.
grant select, insert on table public.line_report_events to service_role;
grant update (reply_status, reply_error) on table public.line_report_events to service_role;

comment on table public.line_report_links is
  'Server-only. LINE userId of the LINE Report OA -> CaseMYP users.userid. Admin sets approved=true.';
comment on table public.line_report_groups is
  'Server-only. LINE groups allowed to send case reports. Admin sets active=true.';
comment on table public.line_report_events is
  'Server-only idempotency and audit log of LINE Report webhook events.';

-- Records one report event atomically:
-- idempotency row, authorization, case row lock, append to report, history row.
create or replace function public.casemyp_line_report_v1(
  p_event_id text,
  p_event_at timestamptz,
  p_is_redelivery boolean,
  p_source_type text,
  p_line_user_id text,
  p_group_id text,
  p_caseid text,
  p_report text
) returns jsonb
language plpgsql
-- Definer so it can finalize its own event row while service_role keeps
-- only INSERT/SELECT (+ reply columns) on the append-only events table.
-- search_path is empty and every object is schema-qualified.
security definer
set search_path = ''
as $fn$
declare
  v_prev public.line_report_events%rowtype;
  v_uid text;
  v_username text;
  v_name text;
  v_role text;
  v_case public.cases%rowtype;
  v_status text;
  v_report text := btrim(coalesce(p_report,''), E' \t\r\n');
  v_when text := to_char(p_event_at at time zone 'Asia/Bangkok','DD/MM/YYYY HH24:MI');
  v_when_s text := to_char(p_event_at at time zone 'Asia/Bangkok','DD/MM/YYYY HH24:MI:SS');
  v_entry text;
begin
  if p_event_id is null or p_event_id !~ '^[0-9A-Za-z]{10,64}$'
     or p_event_at is null
     or p_source_type not in ('user','group')
     or p_line_user_id is null or p_line_user_id !~ '^U[0-9A-Fa-f]{32}$'
     or (p_source_type = 'group' and (p_group_id is null or p_group_id !~ '^C[0-9A-Fa-f]{32}$')) then
    raise exception 'casemyp_line_report_v1: invalid arguments' using errcode = '22023';
  end if;

  -- Idempotency. A concurrent duplicate blocks here until the first transaction
  -- ends, then returns the stored outcome. A rolled-back attempt leaves no row.
  insert into public.line_report_events(
    webhook_event_id, event_at, is_redelivery, source_type, line_user_id, group_id,
    caseid, report_text, status
  ) values (
    p_event_id, p_event_at, coalesce(p_is_redelivery,false), p_source_type, p_line_user_id,
    case when p_source_type = 'group' then p_group_id end,
    left(p_caseid, 20), left(v_report, 5000), 'invalid_format'
  ) on conflict (webhook_event_id) do nothing;
  if not found then
    select * into v_prev from public.line_report_events where webhook_event_id = p_event_id;
    return jsonb_build_object(
      'success', v_prev.status = 'recorded', 'duplicate', true, 'status', v_prev.status,
      'caseId', v_prev.caseid, 'actorName', v_prev.actor_name,
      'recordedAt', to_char(v_prev.event_at at time zone 'Asia/Bangkok','DD/MM/YYYY HH24:MI'));
  end if;

  if p_source_type = 'group' then
    insert into public.line_report_groups(group_id) values (p_group_id)
      on conflict (group_id) do nothing;
    if not exists (select 1 from public.line_report_groups g
                   where g.group_id = p_group_id and g.active) then
      v_status := 'group_not_allowed';
    end if;
  end if;

  if v_status is null then
    select u.userid, u.username, u.name, u.role into v_uid, v_username, v_name, v_role
      from public.line_report_links l
      join public.users u on u.userid = l.userid
     where l.line_user_id = p_line_user_id and l.approved and u.status = 'active';
    if not found then v_status := 'user_not_linked'; end if;
  end if;

  if v_status is null and (coalesce(p_caseid,'') !~ '^[0-9]{7}$'
                           or v_report = '' or length(v_report) > 5000) then
    v_status := 'invalid_format';
  end if;

  if v_status is null then
    select * into v_case from public.cases c
     where c.caseid = p_caseid and c.deleted_at is null
     for update;
    if not found then v_status := 'case_not_found'; end if;
  end if;

  -- Same rule as the existing gateway: Admin and the 'art' operations
  -- account may update any case; other Sales only their own cases.
  if v_status is null and not (
       v_role = 'Admin'
    or (v_role = 'Sales' and (v_username = 'art'
                                    or coalesce(v_case.sales,'') = coalesce(v_name,'')))) then
    v_status := 'forbidden';
  end if;

  if v_status is not null then
    update public.line_report_events
       set status = v_status, actor_userid = v_uid, actor_name = v_name
     where webhook_event_id = p_event_id;
    return jsonb_build_object('success', false, 'duplicate', false, 'status', v_status,
                              'caseId', p_caseid, 'actorName', v_name);
  end if;

  v_entry := '[' || v_when || ' ' || coalesce(nullif(v_name,''), v_username)
             || ' via LINE] ' || v_report;
  update public.cases c
     set report = case when btrim(coalesce(c.report,'')) = '' then v_entry
                       else c.report || E'\n\n' || v_entry end,
         updatedat = v_when_s,
         version = coalesce(c.version,1) + 1
   where c.caseid = v_case.caseid;

  insert into public.history(caseid, sales, action, detail, createdat)
  values (v_case.caseid, coalesce(nullif(v_name,''), v_username),
          '📝 LINE Report', 'LINE Report: ' || v_report, v_when_s);

  update public.line_report_events
     set status = 'recorded', actor_userid = v_uid, actor_name = v_name,
         history_recorded = true
   where webhook_event_id = p_event_id;

  return jsonb_build_object('success', true, 'duplicate', false, 'status', 'recorded',
    'caseId', v_case.caseid, 'actorName', coalesce(nullif(v_name,''), v_username),
    'recordedAt', v_when);
end;
$fn$;

-- 1:1 chat "ลงทะเบียน <username>": creates or refreshes a pending link.
-- Always returns the same neutral answer, so it cannot be used to probe usernames.
create or replace function public.casemyp_line_report_register_v1(
  p_line_user_id text,
  p_username text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_user record;
  v_link public.line_report_links%rowtype;
begin
  if p_line_user_id is null or p_line_user_id !~ '^U[0-9A-Fa-f]{32}$' then
    raise exception 'casemyp_line_report_register_v1: invalid arguments' using errcode = '22023';
  end if;
  select * into v_link from public.line_report_links where line_user_id = p_line_user_id;
  if found and v_link.approved then
    return jsonb_build_object('status','already_approved');
  end if;
  select u.userid into v_user from public.users u
   where lower(u.username) = lower(btrim(coalesce(p_username,''))) and u.status = 'active'
   limit 1;
  if found then
    insert into public.line_report_links(line_user_id, userid, requested_username)
    values (p_line_user_id, v_user.userid, left(btrim(p_username),80))
    on conflict (line_user_id) do update
      set userid = excluded.userid, requested_username = excluded.requested_username,
          updated_at = now()
      where not public.line_report_links.approved;
  end if;
  return jsonb_build_object('status','pending');
end;
$fn$;

-- Records a group the bot was added to, inactive until an admin approves it.
create or replace function public.casemyp_line_report_seen_group_v1(p_group_id text)
returns void
language sql
security invoker
set search_path = ''
as $fn$
  insert into public.line_report_groups(group_id)
  select p_group_id where p_group_id ~ '^C[0-9A-Fa-f]{32}$'
  on conflict (group_id) do nothing;
$fn$;

revoke all on function public.casemyp_line_report_v1(text,timestamptz,boolean,text,text,text,text,text) from public, anon, authenticated;
revoke all on function public.casemyp_line_report_register_v1(text,text) from public, anon, authenticated;
revoke all on function public.casemyp_line_report_seen_group_v1(text) from public, anon, authenticated;
grant execute on function public.casemyp_line_report_v1(text,timestamptz,boolean,text,text,text,text,text) to service_role;
grant execute on function public.casemyp_line_report_register_v1(text,text) to service_role;
grant execute on function public.casemyp_line_report_seen_group_v1(text) to service_role;

commit;

-- Verification (read-only):
-- select to_regclass('public.line_report_links'), to_regclass('public.line_report_groups'),
--        to_regclass('public.line_report_events');
