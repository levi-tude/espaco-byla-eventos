-- Endurecimento da auditoria de segurança (bc-8712373c sobre 83e35ff): 1 item alto + 5 médios.
--
-- 1) [Alto] Sessão NOVA num evento já à venda furava a trava do PIX (o gatilho só olhava
--    UPDATE e event_sessions.sales_open nasce true). Agora o gatilho roda em INSERT e UPDATE:
--    no INSERT, se o EVENTO já está à venda e o organizador está sem PIX (ou com Termos
--    vencidos), a sessão nasce fechada (sem quebrar save_event_sessions/create_organizer_event,
--    que vale para qualquer função ou escrita direta); no UPDATE continua recusando a abertura.
-- 2) [Médio] Termos vigentes ao abrir vendas: organizer_settings.min_terms_version (versão
--    mínima aceita, formato AAAA-MM-DD) passa a valer nos gatilhos de evento e sessão
--    (ORG_ESTADO:termos). Nula = sem trava no banco (o app continua conferindo a versão exata).
-- 5) [Médio] anon deixa de ler as colunas internas de events (moderação/auditoria):
--    approval_note, approval_decided_by, approval_decided_at, submitted_at, deleted_by.
--    Privilégio por coluna; authenticated (equipe/organizador) não muda.
-- 6) [Médio] Tipo com código de liberação (unlock_code_hash):
--    a) create_checkout_order exige, em cada item de tipo restrito, o hash do código
--       (chave "unlock_code_hash" do item, vinda do cookie assinado do servidor);
--    b) session_ticket_types deixa de mostrar ao público as linhas de tipos restritos
--       (como ticket_types desde 20261113165300).
--
-- ORDEM DE DEPLOY: primeiro o código (merge + deploy), DEPOIS esta migration. O código novo
-- funciona com o banco antigo (a chave extra do item é ignorada; as consultas públicas de
-- events já listam só colunas públicas). O contrário quebraria: o código antigo lê
-- events com select("*") na página pública e não manda o hash dos tipos restritos.
--
-- Sem DROP de tabela/coluna, sem DELETE, sem alteração de dados existentes (só o valor da
-- configuração nova). Não aplicar sem o OK do Levi e sem conferir o projeto Espaço Byla Eventos.

-- 2) Versão mínima dos Termos do organizador para abrir vendas ------------------------------

alter table public.organizer_settings
  add column min_terms_version text
    check (min_terms_version is null or min_terms_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$');

-- Mesma versão de ORGANIZER_TERMS_VERSION (src/lib/legal/organizer-terms.ts). Ao publicar
-- Termos novos, atualizar aqui SÓ depois que o app novo estiver no ar.
update public.organizer_settings set min_terms_version = '2026-10-19' where id = 1;

-- Verdadeiro só quando o organizador aceitou uma versão dos Termos anterior à mínima.
-- Mesma regra de visibilidade de organizer_pix_missing: para terceiros devolve falso.
-- @@organizer_terms_outdated
create function public.organizer_terms_outdated(p_organizer_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_organizer_id is not null
    and (
      (select auth.uid()) is null
      or (select auth.uid()) = p_organizer_id
      or exists (select 1 from public.staff_profiles sp where sp.user_id = (select auth.uid()))
    )
    and exists (
      select 1
      from public.organizer_profiles op
      cross join public.organizer_settings s
      where op.user_id = p_organizer_id
        and s.id = 1
        and s.min_terms_version is not null
        and (op.terms_version is null or op.terms_version < s.min_terms_version)
    );
$$;
-- @@end organizer_terms_outdated

-- 1 e 2) Gatilho do evento: igual a 20261201100000, mais a trava dos Termos ao abrir vendas.
-- @@events_guard_organizer
create or replace function public.events_guard_organizer()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_flow boolean := coalesce(current_setting('byla.organizer_flow', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    if not v_flow and (
      new.organizer_id is not null or new.approval_status <> 'aprovado'
      or new.submitted_at is not null or new.approval_decided_by is not null
      or new.approval_decided_at is not null or new.approval_note is not null
      or new.deleted_at is not null or new.deleted_by is not null
    ) then
      raise exception 'ORG_ESTADO: Evento de organizador só pelo fluxo próprio.';
    end if;
  else
    if new.organizer_id is distinct from old.organizer_id then
      if not (
        v_flow
        and old.organizer_id is null
        and new.organizer_id is not null
      ) then
        raise exception 'ORG_DONO: O dono do evento não muda.';
      end if;
    end if;
    if not v_flow and (
      new.approval_status, new.submitted_at, new.approval_decided_by, new.approval_decided_at,
      new.approval_note, new.deleted_at, new.deleted_by
    ) is distinct from (
      old.approval_status, old.submitted_at, old.approval_decided_by, old.approval_decided_at,
      old.approval_note, old.deleted_at, old.deleted_by
    ) then
      raise exception 'ORG_ESTADO: Aprovação e exclusão só pelo fluxo próprio.';
    end if;
  end if;

  if new.sales_open and (
    new.deleted_at is not null
    or (new.organizer_id is not null and new.approval_status <> 'aprovado')
  ) then
    raise exception 'ORG_ESTADO: Evento de organizador só abre vendas depois de aprovado.';
  end if;

  if new.organizer_id is not null and (
    (new.approval_status = 'em_analise'
      and (tg_op = 'INSERT' or old.approval_status is distinct from 'em_analise'))
    or (new.sales_open and (tg_op = 'INSERT' or not old.sales_open))
  ) and public.organizer_pix_missing(new.organizer_id) then
    raise exception 'ORG_ESTADO:sem_pix';
  end if;

  if new.organizer_id is not null
    and new.sales_open and (tg_op = 'INSERT' or not old.sales_open)
    and public.organizer_terms_outdated(new.organizer_id) then
    raise exception 'ORG_ESTADO:termos';
  end if;
  return new;
end;
$$;
-- @@end events_guard_organizer

-- 1) Sessões: INSERT e UPDATE. No INSERT a sessão nasce fechada se o evento JÁ está à venda
-- e o dono está sem PIX ou com Termos vencidos (evento fechado não vende: a abertura do
-- evento passa pelo gatilho acima). No UPDATE (abrir), recusa como antes.
-- @@event_sessions_guard_organizer_pix
create or replace function public.event_sessions_guard_organizer_pix()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_organizer uuid;
  v_event_open boolean;
begin
  if not new.sales_open then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.sales_open then
    return new;
  end if;

  select e.organizer_id, e.sales_open into v_organizer, v_event_open
  from public.events e where e.id = new.event_id;
  if v_organizer is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if v_event_open and (
      public.organizer_pix_missing(v_organizer) or public.organizer_terms_outdated(v_organizer)
    ) then
      new.sales_open := false;
    end if;
    return new;
  end if;

  if public.organizer_pix_missing(v_organizer) then
    raise exception 'ORG_ESTADO:sem_pix';
  end if;
  if public.organizer_terms_outdated(v_organizer) then
    raise exception 'ORG_ESTADO:termos';
  end if;
  return new;
end;
$$;
-- @@end event_sessions_guard_organizer_pix

drop trigger event_sessions_guard_organizer_pix on public.event_sessions;
create trigger event_sessions_guard_organizer_pix
  before insert or update of sales_open on public.event_sessions
  for each row execute function public.event_sessions_guard_organizer_pix();

-- 5) Colunas internas de events fora do alcance do anon ------------------------------------
-- O anon lia a tabela inteira (grant de tabela em 20261020100000). Agora só as colunas
-- públicas; o RLS (events_public_read) continua decidindo as linhas.
revoke select on table public.events from anon;
grant select (
  id, slug, name, description, venue, starts_at, cover_image_url, capacity,
  inteira_quota, meia_quota, sales_open, published_at, hidden_from_past,
  organizer_id, approval_status, deleted_at, created_at, updated_at
) on table public.events to anon;

-- 6b) session_ticket_types: tipos restritos fora da leitura pública -----------------------
alter policy session_ticket_types_public_read on public.session_ticket_types
  using (
    (
      on_sale and exists (
        select 1
        from public.event_sessions s
        join public.events e on e.id = s.event_id
        join public.ticket_types tt on tt.id = session_ticket_types.ticket_type_id
        where s.id = session_ticket_types.session_id and s.archived_at is null
          and e.sales_open = true and e.deleted_at is null
          and tt.archived_at is null and tt.kind <> 'cortesia'
          and tt.unlock_code_hash is null
      )
    )
    or public.is_staff()
    or exists (
      select 1 from public.event_sessions s
      where s.id = session_ticket_types.session_id and public.owns_event(s.event_id)
    )
  );

-- 6a) create_checkout_order: igual a 20261113160000, mais a prova do código por item --------
-- @@create_checkout_order
create or replace function public.create_checkout_order(
  p_event_id uuid,
  p_buyer_name text,
  p_buyer_email text,
  p_buyer_phone text,
  p_payment_provider text,
  p_public_token text,
  p_items jsonb,
  p_privacy_policy_version text default null,
  p_session_id uuid default null,
  p_expected_fee_rate_bps integer default null,
  p_expected_fee_min_cents integer default null,
  p_terms_version text default null
)
returns table(order_id uuid, total_cents integer, expires_at timestamptz, service_fee_cents integer)
language plpgsql
set search_path = ''
as $$
declare
  v_session public.event_sessions%rowtype;
  v_session_id uuid;
  v_order_id uuid := gen_random_uuid();
  v_expires_at timestamptz := now() + interval '15 minutes';
  v_privacy_version text := nullif(btrim(p_privacy_policy_version), '');
  v_terms_version text := nullif(btrim(p_terms_version), '');
  v_item jsonb;
  v_qty integer;
  v_type_id uuid;
  v_type_ids uuid[] := '{}';
  v_qtys integer[] := '{}';
  v_people integer;
  v_capacity_people integer;
  v_total_cents integer;
  v_fee_cents integer;
  v_fee_rate integer := 0;
  v_fee_min integer := 0;
  v_card_snap integer := 0;
  v_pix_snap integer := 0;
  v_fee_unit integer;
  v_occupied bigint;
  v_taken bigint;
  v_quota integer;
  v_line record;
  v_item_id uuid;
  v_ticket_count integer;
  v_line_total integer;
  v_base integer;
  v_settings public.service_fee_settings%rowtype;
begin
  perform 1 from public.events e where e.id = p_event_id for share;
  if not found then
    raise exception 'Evento não encontrado.';
  end if;
  v_session_id := coalesce(p_session_id, public.event_single_session_id(p_event_id));
  if v_session_id is null then
    raise exception 'SESSAO_INDISPONIVEL: Escolha a sessão.';
  end if;
  select * into v_session from public.event_sessions s where s.id = v_session_id for update;
  if not found
    or v_session.event_id is distinct from p_event_id
    or v_session.archived_at is not null
    or v_session.status <> 'ativa' then
    raise exception 'SESSAO_INDISPONIVEL: Sessão indisponível.';
  end if;
  if not public.session_is_selling(v_session.id) then
    raise exception 'SESSAO_ENCERRADA: As vendas deste evento estão fechadas.';
  end if;

  select * into v_settings from public.service_fee_settings s where s.id = 1;
  if found and v_settings.enabled then
    v_fee_min := v_settings.min_cents;
    if v_settings.per_method_enabled then
      v_fee_rate := v_settings.card_rate_bps;
      v_card_snap := v_settings.card_rate_bps;
      v_pix_snap := v_settings.pix_rate_bps;
    else
      v_fee_rate := v_settings.rate_bps;
      v_card_snap := v_settings.rate_bps;
      v_pix_snap := v_settings.rate_bps;
    end if;
  else
    v_fee_rate := 0;
    v_fee_min := 0;
    v_card_snap := 0;
    v_pix_snap := 0;
  end if;

  if p_expected_fee_rate_bps is not null
    and (p_expected_fee_rate_bps <> v_fee_rate
      or coalesce(p_expected_fee_min_cents, v_fee_min) <> v_fee_min) then
    raise exception 'TAXA_MUDOU: Os valores foram atualizados.';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 20 then
    raise exception 'TIPO_INDISPONIVEL: Selecione quantidades válidas de ingressos.';
  end if;
  if nullif(btrim(p_buyer_name), '') is null or nullif(btrim(p_buyer_email), '') is null then
    raise exception 'Preencha nome e e-mail para continuar.';
  end if;

  for v_item in select e.item from jsonb_array_elements(p_items) as e(item) loop
    if jsonb_typeof(v_item) <> 'object'
      or jsonb_typeof(v_item -> 'qty') is distinct from 'number'
      or (v_item ->> 'qty') !~ '^[0-9]{1,2}$' then
      raise exception 'TIPO_INDISPONIVEL: Selecione quantidades válidas de ingressos.';
    end if;
    v_qty := (v_item ->> 'qty')::integer;
    if v_qty not between 1 and 10 then
      raise exception 'TIPO_INDISPONIVEL: Selecione quantidades válidas de ingressos.';
    end if;

    v_type_id := null;
    if v_item ? 'ticket_type_id' then
      if coalesce(v_item ->> 'ticket_type_id', '')
        !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'TIPO_INDISPONIVEL: Tipo de ingresso inválido.';
      end if;
      v_type_id := (v_item ->> 'ticket_type_id')::uuid;
    elsif v_item ->> 'kind' in ('inteira', 'meia') then
      select tt.id into v_type_id
      from public.ticket_types tt
      where tt.event_id = p_event_id
        and tt.preset = (v_item ->> 'kind')
        and tt.archived_at is null
        and tt.active;
    end if;

    if v_type_id is null or v_type_id = any(v_type_ids) then
      raise exception 'TIPO_INDISPONIVEL: Um dos tipos de ingresso selecionados está indisponível.';
    end if;
    -- Tipo restrito: o item precisa trazer o hash do código liberado (cookie assinado no app).
    if exists (
      select 1 from public.ticket_types tt
      where tt.id = v_type_id
        and tt.unlock_code_hash is not null
        and tt.unlock_code_hash is distinct from (v_item ->> 'unlock_code_hash')
    ) then
      raise exception 'TIPO_RESTRITO: Este tipo de ingresso precisa do código de liberação.';
    end if;
    v_type_ids := v_type_ids || v_type_id;
    v_qtys := v_qtys || v_qty;
  end loop;

  if (
    select count(*)
    from public.ticket_types tt
    join public.session_ticket_types stt
      on stt.ticket_type_id = tt.id and stt.session_id = v_session.id
    where tt.id = any(v_type_ids)
      and tt.event_id = p_event_id
      and tt.archived_at is null
      and tt.active
      and tt.kind <> 'cortesia'
      and stt.on_sale
  ) <> cardinality(v_type_ids) then
    raise exception 'TIPO_INDISPONIVEL: Um dos tipos de ingresso selecionados está indisponível.';
  end if;

  select coalesce(sum(r.qty * tt.people_per_unit), 0)::integer,
         coalesce(sum(r.qty * stt.price_cents), 0)::integer,
         coalesce(sum(r.qty * public.service_fee_for_price(stt.price_cents, v_fee_rate, v_fee_min)), 0)::integer
  into v_people, v_total_cents, v_fee_cents
  from unnest(v_type_ids, v_qtys) as r(ticket_type_id, qty)
  join public.ticket_types tt on tt.id = r.ticket_type_id
  join public.session_ticket_types stt
    on stt.ticket_type_id = tt.id and stt.session_id = v_session.id;

  select coalesce(sum(r.qty * tt.people_per_unit), 0)::integer
  into v_capacity_people
  from unnest(v_type_ids, v_qtys) as r(ticket_type_id, qty)
  join public.ticket_types tt on tt.id = r.ticket_type_id
  where tt.unlock_code_hash is null;

  if v_people not between 1 and 10 then
    raise exception 'LIMITE_PESSOAS: Selecione de 1 a 10 pessoas por compra.';
  end if;
  if v_total_cents <= 0 then
    raise exception 'TIPO_INDISPONIVEL: Um dos tipos de ingresso selecionados está indisponível.';
  end if;

  v_occupied := public.session_occupied_count(v_session.id);
  if v_occupied + v_capacity_people > v_session.capacity then
    raise exception 'ESGOTADO_EVENTO:%', greatest(v_session.capacity - v_occupied, 0);
  end if;

  for v_line in
    select tt.kind, sum(r.qty * tt.people_per_unit)::integer as people
    from unnest(v_type_ids, v_qtys) as r(ticket_type_id, qty)
    join public.ticket_types tt on tt.id = r.ticket_type_id
    where tt.unlock_code_hash is null
    group by tt.kind
  loop
    v_quota := case v_line.kind
      when 'inteira' then v_session.inteira_quota
      when 'meia' then v_session.meia_quota
    end;
    if v_quota is not null then
      v_taken := public.session_kind_occupied_count(v_session.id, v_line.kind);
      if v_taken + v_line.people > v_quota then
        raise exception 'ESGOTADO_CATEGORIA:%:%', v_line.kind, greatest(v_quota - v_taken, 0);
      end if;
    end if;
  end loop;

  for v_line in
    select tt.id, stt.max_units, r.qty
    from unnest(v_type_ids, v_qtys) as r(ticket_type_id, qty)
    join public.ticket_types tt on tt.id = r.ticket_type_id
    join public.session_ticket_types stt
      on stt.ticket_type_id = tt.id and stt.session_id = v_session.id
    where stt.max_units is not null
  loop
    v_taken := public.session_type_units_taken(v_session.id, v_line.id);
    if v_taken + v_line.qty > v_line.max_units then
      raise exception 'ESGOTADO_TIPO:%:%', v_line.id, greatest(v_line.max_units - v_taken, 0);
    end if;
  end loop;

  insert into public.orders (
    id, event_id, session_id, buyer_name, buyer_email, buyer_phone, total_cents,
    tickets_subtotal_cents, service_fee_cents, service_fee_rate_bps, service_fee_min_cents,
    card_rate_bps_snapshot, pix_rate_bps_snapshot, fee_priced_at, payment_method, status,
    public_token, payment_provider, payment_external_id, expires_at, privacy_policy_version,
    privacy_accepted_at, terms_version, terms_accepted_at
  ) values (
    v_order_id, p_event_id, v_session.id, btrim(p_buyer_name), lower(btrim(p_buyer_email)),
    nullif(btrim(p_buyer_phone), ''), v_total_cents + v_fee_cents,
    v_total_cents, v_fee_cents, v_fee_rate, v_fee_min,
    v_card_snap, v_pix_snap, now(), null, 'pendente', p_public_token,
    p_payment_provider, v_order_id::text, v_expires_at, v_privacy_version,
    case when v_privacy_version is not null then now() end,
    v_terms_version, case when v_terms_version is not null then now() end
  );

  for v_line in
    select tt.id, tt.name, tt.kind, stt.price_cents, tt.people_per_unit, r.qty
    from unnest(v_type_ids, v_qtys) with ordinality as r(ticket_type_id, qty, position)
    join public.ticket_types tt on tt.id = r.ticket_type_id
    join public.session_ticket_types stt
      on stt.ticket_type_id = tt.id and stt.session_id = v_session.id
    order by r.position
  loop
    v_item_id := gen_random_uuid();
    v_line_total := v_line.price_cents * v_line.qty;
    v_ticket_count := v_line.qty * v_line.people_per_unit;
    v_base := v_line_total / v_ticket_count;
    v_fee_unit := public.service_fee_for_price(v_line.price_cents, v_fee_rate, v_fee_min);

    insert into public.order_items (
      id, order_id, ticket_type_id, name, kind, unit_price_cents, people_per_unit,
      quantity, line_total_cents, service_fee_unit_cents, service_fee_total_cents
    ) values (
      v_item_id, v_order_id, v_line.id, v_line.name, v_line.kind, v_line.price_cents,
      v_line.people_per_unit, v_line.qty, v_line_total, v_fee_unit, v_fee_unit * v_line.qty
    );

    insert into public.tickets (
      order_id, event_id, session_id, ticket_type_id, order_item_id, kind, status, code,
      buyer_name, price_cents
    )
    select
      v_order_id, p_event_id, v_session.id, v_line.id, v_item_id, v_line.kind, 'nao_pago',
      gen_random_uuid()::text, btrim(p_buyer_name),
      v_base + case when g.n = 1 then v_line_total - v_base * v_ticket_count else 0 end
    from generate_series(1, v_ticket_count) as g(n);
  end loop;

  return query select v_order_id, v_total_cents + v_fee_cents, v_expires_at, v_fee_cents;
end;
$$;
-- @@end create_checkout_order

-- Permissões -------------------------------------------------------------------------------

revoke all on function public.organizer_terms_outdated(uuid) from public, anon;
grant execute on function public.organizer_terms_outdated(uuid) to authenticated, service_role;
revoke all on function public.event_sessions_guard_organizer_pix() from public, anon, authenticated, service_role;
revoke all on function public.create_checkout_order(uuid, text, text, text, text, text, jsonb, text, uuid, integer, integer, text) from public, anon, authenticated;
grant execute on function public.create_checkout_order(uuid, text, text, text, text, text, jsonb, text, uuid, integer, integer, text) to service_role;
