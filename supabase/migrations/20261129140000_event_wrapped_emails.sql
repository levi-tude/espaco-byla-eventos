-- Retrospectiva por e-mail depois do evento (D+1).
-- Destinatários: o Admin (ALERT_EMAIL no site) e o organizador dono.
-- Um envio por evento por destinatário. Sem dado de cliente e sem conta Pix.
-- As funções são só para service_role (o cron e as ações Admin do site).

-- 1) Histórico de envio ---------------------------------------------------------

create table if not exists public.event_wrapped_emails (
  event_id uuid not null references public.events (id) on delete cascade,
  recipient_role text not null check (recipient_role in ('admin', 'organizador')),
  recipient_user_id uuid,
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (event_id, recipient_role)
);

comment on table public.event_wrapped_emails is
  'Envio da retrospectiva por e-mail: no máximo um por evento e papel (admin ou organizador).';

alter table public.event_wrapped_emails enable row level security;
revoke all on table public.event_wrapped_emails from public, anon, authenticated, service_role;

-- 2) O evento já terminou / já passou o D+1 ------------------------------------

-- @@event_wrapped_ended
create or replace function public.event_wrapped_ended(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.events e
    where e.id = p_event_id
      and e.deleted_at is null
      and e.published_at is not null
      and exists (
        select 1
        from public.event_sessions s
        where s.event_id = e.id
          and s.status = 'ativa'
          and s.archived_at is null
      )
      and not exists (
        select 1
        from public.event_sessions s
        where s.event_id = e.id
          and s.status = 'ativa'
          and s.archived_at is null
          and coalesce(s.ends_at, s.starts_at) > now()
      )
  );
$$;
-- @@end event_wrapped_ended

-- @@event_wrapped_due
-- Automático só no D+1 e nos 7 dias seguintes, para um cron novo não disparar
-- retrospectiva de evento antigo. O envio manual continua valendo depois disso.
create or replace function public.event_wrapped_due(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.event_wrapped_ended(p_event_id)
    and (now() at time zone 'America/Sao_Paulo')::date >= public.event_fee_due_date(p_event_id)
    and public.event_fee_due_date(p_event_id) >= (now() at time zone 'America/Sao_Paulo')::date - 7;
$$;
-- @@end event_wrapped_due

-- 3) Números do e-mail (os mesmos saldos do relatório) -------------------------

-- @@event_wrapped_payload
create or replace function public.event_wrapped_payload(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_name text;
  v_organizer uuid;
  v_share bigint;
  v_fee_due bigint;
  v_fee_paid bigint;
  v_fee_balance bigint;
  v_refunded_orders integer;
  v_valid integer;
  v_present integer;
begin
  select e.name, e.organizer_id
    into v_name, v_organizer
  from public.events e
  where e.id = p_event_id and e.deleted_at is null;

  if v_name is null then
    return null;
  end if;

  select b.share_cents into v_share
  from public.organizer_event_balance(p_event_id) b;

  select f.fee_due_cents, f.paid_out_cents, f.balance_cents, f.refunded_orders
    into v_fee_due, v_fee_paid, v_fee_balance, v_refunded_orders
  from public.event_fee_balance(p_event_id) f;

  select
    count(*) filter (where t.status in ('pago', 'check_in'))::integer,
    count(*) filter (where t.status = 'check_in')::integer
    into v_valid, v_present
  from public.tickets t
  where t.event_id = p_event_id;

  return jsonb_build_object(
    'event_id', p_event_id,
    'event_name', v_name,
    'organizer_id', v_organizer,
    'ended', public.event_wrapped_ended(p_event_id),
    'due', public.event_wrapped_due(p_event_id),
    'client_paid_cents', coalesce(v_share, 0) + coalesce(v_fee_due, 0),
    'organizer_cents', coalesce(v_share, 0),
    'service_fee_cents', coalesce(v_fee_due, 0),
    'provider_fee_cents', coalesce(v_fee_due, 0) - coalesce(v_fee_balance, 0) - coalesce(v_fee_paid, 0),
    'net_fee_cents', coalesce(v_fee_balance, 0) + coalesce(v_fee_paid, 0),
    'tickets_valid', coalesce(v_valid, 0),
    'present', coalesce(v_present, 0),
    'refunded_orders', coalesce(v_refunded_orders, 0),
    'payout_due_date', public.event_payout_due_date(p_event_id)
  );
end;
$$;
-- @@end event_wrapped_payload

-- 4) Status, fila, reivindicação (idempotente) ---------------------------------

-- @@event_wrapped_status
create or replace function public.event_wrapped_status(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_exists boolean;
  v_admin timestamptz;
  v_org timestamptz;
begin
  select exists (
    select 1 from public.events e where e.id = p_event_id and e.deleted_at is null
  ) into v_exists;
  if not v_exists then
    return null;
  end if;

  select w.sent_at into v_admin
  from public.event_wrapped_emails w
  where w.event_id = p_event_id and w.recipient_role = 'admin' and w.sent_at is not null;

  select w.sent_at into v_org
  from public.event_wrapped_emails w
  where w.event_id = p_event_id and w.recipient_role = 'organizador' and w.sent_at is not null;

  return jsonb_build_object(
    'event_id', p_event_id,
    'ended', public.event_wrapped_ended(p_event_id),
    'due', public.event_wrapped_due(p_event_id),
    'admin_sent_at', v_admin,
    'organizador_sent_at', v_org
  );
end;
$$;
-- @@end event_wrapped_status

-- @@list_due_event_wrapped
create or replace function public.list_due_event_wrapped()
returns table (event_id uuid, organizer_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.organizer_id
  from public.events e
  where e.deleted_at is null
    and e.published_at is not null
    and public.event_wrapped_due(e.id)
    and exists (
      select 1
      from (values ('admin'::text), ('organizador')) as r(role)
      where (r.role = 'admin' or e.organizer_id is not null)
        and not exists (
          select 1
          from public.event_wrapped_emails w
          where w.event_id = e.id
            and w.recipient_role = r.role
            and w.sent_at is not null
        )
    );
$$;
-- @@end list_due_event_wrapped

-- @@claim_event_wrapped_email
create or replace function public.claim_event_wrapped_email(p_event_id uuid, p_recipient_role text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inserted boolean := false;
  v_sent timestamptz;
  v_claimed timestamptz;
begin
  if p_event_id is null or p_recipient_role not in ('admin', 'organizador') then
    return 'invalid';
  end if;

  if not exists (
    select 1 from public.events e where e.id = p_event_id and e.deleted_at is null
  ) then
    return 'invalid';
  end if;

  insert into public.event_wrapped_emails (event_id, recipient_role, claimed_at)
  values (p_event_id, p_recipient_role, now())
  on conflict (event_id, recipient_role) do nothing
  returning true into v_inserted;

  if v_inserted then
    return 'claimed';
  end if;

  select w.sent_at, w.claimed_at
    into v_sent, v_claimed
  from public.event_wrapped_emails w
  where w.event_id = p_event_id and w.recipient_role = p_recipient_role;

  if v_sent is not null then
    return 'already_sent';
  end if;

  if v_claimed is not null and v_claimed > now() - interval '15 minutes' then
    return 'in_progress';
  end if;

  update public.event_wrapped_emails w
  set claimed_at = now()
  where w.event_id = p_event_id
    and w.recipient_role = p_recipient_role
    and w.sent_at is null;
  if found then
    return 'claimed';
  end if;
  return 'already_sent';
end;
$$;
-- @@end claim_event_wrapped_email

-- @@mark_event_wrapped_email_sent
create or replace function public.mark_event_wrapped_email_sent(
  p_event_id uuid,
  p_recipient_role text,
  p_recipient_user_id uuid
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_event_id is null or p_recipient_role not in ('admin', 'organizador') then
    return false;
  end if;
  update public.event_wrapped_emails w
  set sent_at = now(),
      recipient_user_id = coalesce(p_recipient_user_id, w.recipient_user_id)
  where w.event_id = p_event_id
    and w.recipient_role = p_recipient_role
    and w.sent_at is null;
  return found;
end;
$$;
-- @@end mark_event_wrapped_email_sent

-- @@release_event_wrapped_email
create or replace function public.release_event_wrapped_email(p_event_id uuid, p_recipient_role text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_event_id is null or p_recipient_role not in ('admin', 'organizador') then
    return false;
  end if;
  delete from public.event_wrapped_emails w
  where w.event_id = p_event_id
    and w.recipient_role = p_recipient_role
    and w.sent_at is null;
  return found;
end;
$$;
-- @@end release_event_wrapped_email

revoke all on function public.event_wrapped_ended(uuid) from public, anon, authenticated, service_role;
revoke all on function public.event_wrapped_due(uuid) from public, anon, authenticated, service_role;
revoke all on function public.event_wrapped_payload(uuid) from public, anon, authenticated, service_role;
revoke all on function public.event_wrapped_status(uuid) from public, anon, authenticated, service_role;
revoke all on function public.list_due_event_wrapped() from public, anon, authenticated, service_role;
revoke all on function public.claim_event_wrapped_email(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.mark_event_wrapped_email_sent(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.release_event_wrapped_email(uuid, text) from public, anon, authenticated, service_role;

grant execute on function public.event_wrapped_ended(uuid) to service_role;
grant execute on function public.event_wrapped_due(uuid) to service_role;
grant execute on function public.event_wrapped_payload(uuid) to service_role;
grant execute on function public.event_wrapped_status(uuid) to service_role;
grant execute on function public.list_due_event_wrapped() to service_role;
grant execute on function public.claim_event_wrapped_email(uuid, text) to service_role;
grant execute on function public.mark_event_wrapped_email_sent(uuid, text, uuid) to service_role;
grant execute on function public.release_event_wrapped_email(uuid, text) to service_role;
