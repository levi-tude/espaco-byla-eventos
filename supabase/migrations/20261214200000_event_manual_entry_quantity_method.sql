-- Quantidade e forma de pagamento do recebido fora da plataforma.
--
-- A descrição continua sendo o texto livre. Estas colunas são opcionais e,
-- quando preenchidas, passam a ser a fonte da contagem no e-mail e no
-- fechamento. Sem elas, o site ainda lê a descrição (reserva explícita).
--
-- As 6 linhas já gravadas são imutáveis pelo gatilho. O backfill desliga
-- o gatilho só neste UPDATE, casa id + valor (sem nome e sem conta) e
-- liga o gatilho de novo. Não foi aplicado por este PR: espera aprovação.
--
-- Contagem combinada com os ingressos do site, sem vínculo entre as tabelas:
-- bônus de verdade = cortesias válidas − ingressos pagos fora.

alter table public.event_manual_entries
  add column if not exists quantity integer,
  add column if not exists payment_method text;

alter table public.event_manual_entries drop constraint if exists event_manual_entries_quantity_check;
alter table public.event_manual_entries
  add constraint event_manual_entries_quantity_check
  check (quantity is null or quantity between 1 and 30);

alter table public.event_manual_entries drop constraint if exists event_manual_entries_payment_method_check;
alter table public.event_manual_entries
  add constraint event_manual_entries_payment_method_check
  check (payment_method is null or payment_method in ('pix', 'cartao', 'maquininha', 'outro'));

comment on column public.event_manual_entries.quantity is
  'Ingressos deste lançamento. Nulo = ainda não classificado; a tela usa a descrição.';
comment on column public.event_manual_entries.payment_method is
  'pix, cartao, maquininha ou outro. Nulo = ainda não classificado.';

alter table public.event_manual_entries disable trigger event_manual_entries_immutable;

update public.event_manual_entries
set quantity = v.quantity, payment_method = v.payment_method
from (values
  ('3b2e4a1d-1699-46e8-93f0-6c3e4b66e5be'::uuid, 4500, 1, 'cartao'),
  ('efcb055a-75c9-4a4d-a959-fe62f8df3327'::uuid, 4500, 1, 'pix'),
  ('ea2a8f2b-a8c0-430c-a1e3-16f455f75fe2'::uuid, 9000, 2, 'pix'),
  ('0ab3a02e-5055-4eae-950d-788ce7c5ec80'::uuid, 6000, 2, 'pix'),
  ('3138ba36-6bea-4211-9d79-f202f490b996'::uuid, 3000, 1, 'pix'),
  ('80d5298d-0395-420e-9ff8-0d443d248014'::uuid, 6000, 1, 'pix')
) as v(id, amount_cents, quantity, payment_method)
where event_manual_entries.id = v.id
  and event_manual_entries.amount_cents = v.amount_cents
  and event_manual_entries.kind = 'meia_fora';

alter table public.event_manual_entries enable trigger event_manual_entries_immutable;

-- @@event_wrapped_off_platform
create or replace function public.event_wrapped_off_platform(p_event_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'kind', m.kind,
        'description', m.description,
        'amount_cents', m.amount_cents,
        'quantity', m.quantity,
        'payment_method', m.payment_method
      )
      order by m.created_at, m.id
    ),
    '[]'::jsonb
  )
  from public.event_manual_entries m
  where m.event_id = p_event_id
    and m.kind in ('diferenca_meia', 'meia_fora', 'inteira_fora', 'correcao');
$$;
-- @@end event_wrapped_off_platform

revoke all on function public.event_wrapped_off_platform(uuid) from public, anon, authenticated, service_role;
grant execute on function public.event_wrapped_off_platform(uuid) to service_role;

-- @@event_manual_entries_report
create or replace function public.event_manual_entries_report(p_actor uuid, p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_access text;
  v_full boolean;
  v_entries jsonb;
  v_total bigint;
begin
  if p_actor is null
     or p_actor is distinct from (select auth.uid())
     or not public.session_is_verified() then
    raise exception 'RELATORIO_ACESSO: Acesso não autorizado.';
  end if;
  v_access := public.actor_event_access(p_actor, p_event_id);
  if v_access is null then
    raise exception 'RELATORIO_ACESSO: Acesso não autorizado.';
  end if;

  if v_access = 'equipe' then
    if public.staff_finance_role(p_actor) is null
       or public.staff_finance_role(p_actor) not in ('admin', 'admin_dev') then
      raise exception 'RELATORIO_ACESSO: Acesso não autorizado.';
    end if;
    v_full := true;
  elsif v_access = 'dono' then
    v_full := false;
  else
    raise exception 'RELATORIO_ACESSO: Acesso não autorizado.';
  end if;

  select coalesce(jsonb_agg(
           case
             when v_full then jsonb_build_object(
               'id', m.id,
               'session_id', m.session_id,
               'kind', m.kind,
               'description', m.description,
               'amount_cents', m.amount_cents,
               'quantity', m.quantity,
               'payment_method', m.payment_method,
               'destination_account', m.destination_account,
               'note', m.note,
               'created_at', m.created_at
             )
             else jsonb_build_object(
               'id', m.id,
               'session_id', m.session_id,
               'kind', m.kind,
               'description', m.description,
               'amount_cents', m.amount_cents,
               'quantity', m.quantity,
               'payment_method', m.payment_method,
               'note', m.note,
               'created_at', m.created_at
             )
           end
           order by m.created_at, m.id
         ), '[]'::jsonb),
         coalesce(sum(m.amount_cents), 0)::bigint
    into v_entries, v_total
  from public.event_manual_entries m
  where m.event_id = p_event_id;

  return jsonb_build_object(
    'full', v_full,
    'total_cents', v_total,
    'entries', v_entries
  );
end;
$$;
-- @@end event_manual_entries_report

revoke all on function public.event_manual_entries_report(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.event_manual_entries_report(uuid, uuid) to authenticated;
