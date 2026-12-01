-- Cadastro do organizador mais leve (PR feat/organizer-onboarding-ux).
--
-- 1) PIX depois do cadastro: as 4 colunas do PIX em organizer_profiles podem ficar
--    nulas, mas só TODAS juntas ("PIX pendente"). Com PIX, continuam valendo as regras de
--    pix_details_problem()/valid_tax_document(). Termos, nome, nome público, WhatsApp e
--    convite continuam NOT NULL.
-- 2) Sem PIX, o organizador não envia evento para aprovação nem abre vendas (evento ou
--    sessão): trava no gatilho, que vale para qualquer função ou escrita direta.
-- 3) Convite com evento da casa (opcional): o Admin escolhe um evento sem dono; ao aceitar
--    o convite, o evento passa para a conta nova (evento_dono_atribuido no audit_log). Se
--    o evento já tiver dono ou tiver sido excluído nesse meio tempo, a conta é criada
--    normalmente e o evento NÃO é atribuído (o Admin atribui à mão depois).
-- 4) Entrada direta depois do cadastro: o e-mail acabou de ser confirmado com o código
--    do convite; o servidor verifica a sessão recém-criada UMA vez, até 10 minutos depois
--    do aceite, amarrada ao hash do convite. Os logins seguintes continuam pedindo o
--    código (ou aparelho lembrado).
--
-- Sem DROP de tabela/coluna, sem DELETE, sem alteração de dados existentes.
-- Não aplicar sem o OK do Levi e sem conferir o projeto Espaço Byla Eventos.

-- 1) Colunas ------------------------------------------------------------------------------

alter table public.organizer_profiles
  alter column pix_key_type drop not null,
  alter column pix_key drop not null,
  alter column pix_holder_name drop not null,
  alter column pix_holder_document drop not null;

-- Tudo ou nada: validada (todas as linhas de hoje têm as 4 preenchidas).
alter table public.organizer_profiles
  add constraint organizer_profiles_pix_all_or_none check (
    (pix_key_type is null and pix_key is null and pix_holder_name is null and pix_holder_document is null)
    or (pix_key_type is not null and pix_key is not null and pix_holder_name is not null
        and pix_holder_document is not null)
  );

-- Mesma regra de antes para quem tem PIX. Continua NOT VALID (como em pix_key_formats):
-- linhas antigas fora do formato novo não travam a migração; insert/update passam a exigir.
alter table public.organizer_profiles drop constraint if exists organizer_profiles_pix_details_check;
alter table public.organizer_profiles
  add constraint organizer_profiles_pix_details_check check (
    pix_key_type is null
    or public.pix_details_problem(pix_key_type, pix_key, pix_holder_name, pix_holder_document) is null
  ) not valid;

alter table public.organizer_invites
  add column event_id uuid references public.events (id) on delete set null,
  add column signup_session_verified_at timestamptz;
alter table public.organizer_invites
  add constraint organizer_invites_event_only_convite check (event_id is null or kind = 'convite');
create index organizer_invites_event_idx on public.organizer_invites (event_id) where event_id is not null;

alter table public.verified_sessions drop constraint if exists verified_sessions_method_check;
alter table public.verified_sessions
  add constraint verified_sessions_method_check
  check (method in ('codigo', 'aparelho', 'emergencia', 'cadastro'));

alter table public.audit_log drop constraint if exists audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action = any (array[
  'convite_gerado', 'convite_revogado', 'convite_usado', 'link_senha_gerado', 'link_senha_pedido',
  'senha_redefinida_link', 'conta_criada', 'conta_suspensa', 'conta_reativada', 'conta_encerrada',
  'aparelhos_esquecidos', 'evento_criado', 'evento_enviado', 'evento_envio_desfeito',
  'evento_aprovado', 'evento_recusado', 'evento_alterado_pos_aprovacao', 'evento_excluido',
  'evento_dono_atribuido',
  'vendas_abertas', 'vendas_pausadas', 'pedido_estorno_criado', 'pedido_exclusao_criado',
  'pedido_mudanca_criado', 'pedido_atendido', 'pedido_recusado', 'pedido_cancelado',
  'tarifa_lancada', 'repasse_registrado', 'repasse_compensado', 'repasse_ajuste',
  'devolucao_recebida', 'devolucao_pendente', 'pix_troca_pedida', 'pix_troca_cancelada',
  'pix_troca_confirmada', 'pix_troca_recusada', 'relatorio_exportado',
  'recebimento_fora_lancado', 'pix_cadastrado'
]::text[]));

-- 2) PIX pendente trava envio e abertura de vendas ---------------------------------------------

-- Verdadeiro só quando o organizador ainda não cadastrou o PIX. Usada pelos gatilhos (que
-- rodam também com a sessão da equipe). Para quem não é o próprio organizador nem da
-- equipe devolve falso: não revela nada sobre contas alheias.
-- @@organizer_pix_missing
create function public.organizer_pix_missing(p_organizer_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_organizer_id is not null
    and (
      (select auth.uid()) is null
      or (select auth.uid()) = p_organizer_id
      or exists (select 1 from public.staff_profiles sp where sp.user_id = (select auth.uid()))
    )
    and exists (
      select 1 from public.organizer_profiles op
      where op.user_id = p_organizer_id and op.pix_key_type is null
    );
$$;
-- @@end organizer_pix_missing

-- Igual à versão de 20261130140000, mais a trava do PIX (só nas transições: um evento que
-- já estava à venda quando foi atribuído não é fechado por isso).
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
  return new;
end;
$$;
-- @@end events_guard_organizer

-- @@event_sessions_guard_organizer_pix
create function public.event_sessions_guard_organizer_pix()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_organizer uuid;
begin
  if new.sales_open and not old.sales_open then
    select e.organizer_id into v_organizer from public.events e where e.id = new.event_id;
    if v_organizer is not null and public.organizer_pix_missing(v_organizer) then
      raise exception 'ORG_ESTADO:sem_pix';
    end if;
  end if;
  return new;
end;
$$;
-- @@end event_sessions_guard_organizer_pix

create trigger event_sessions_guard_organizer_pix
  before update of sales_open on public.event_sessions
  for each row execute function public.event_sessions_guard_organizer_pix();

-- 3) Convite com evento da casa (opcional) ----------------------------------------------------

drop function public.create_organizer_invite(uuid, text, text, text, uuid, uuid);

-- @@create_organizer_invite
create function public.create_organizer_invite(
  p_admin uuid,
  p_token_hash text,
  p_kind text,
  p_label text,
  p_request_id uuid,
  p_target_user_id uuid,
  p_event_id uuid default null
)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id uuid;
  v_label text;
begin
  if not public.staff_is_admin(p_admin) then
    raise exception 'ORG_ACESSO: Acesso negado.';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_kind is null or p_kind not in ('convite', 'redefinir_senha') then
    raise exception 'ORG_CONVITE: Convite inválido.';
  end if;
  if p_event_id is not null and p_kind <> 'convite' then
    raise exception 'ORG_CONVITE: Convite inválido.';
  end if;

  if p_kind = 'convite' then
    v_label := nullif(btrim(coalesce(p_label, '')), '');
    if v_label is not null and char_length(v_label) > 80 then
      raise exception 'ORG_CONVITE: Apelido muito longo.';
    end if;
    if p_request_id is not null then
      perform 1 from public.organizer_signup_requests r where r.id = p_request_id for update;
      if not found then
        raise exception 'ORG_CONVITE: Pedido não encontrado.';
      end if;
    end if;
    if p_event_id is not null then
      -- Só evento da casa (sem dono) e não excluído. A trava serializa dois Admins.
      perform 1 from public.events e
      where e.id = p_event_id and e.organizer_id is null and e.deleted_at is null
      for update;
      if not found then
        raise exception 'ORG_DONO: Evento não encontrado.';
      end if;
      if exists (
        select 1 from public.organizer_invites i
        where i.event_id = p_event_id and i.kind = 'convite'
          and i.used_at is null and i.revoked_at is null and i.expires_at > now()
      ) then
        raise exception 'ORG_CONVITE:evento_ja_convidado';
      end if;
    end if;
  elsif p_target_user_id is null or not exists (
    select 1 from public.organizer_profiles op where op.user_id = p_target_user_id
  ) then
    raise exception 'ORG_ACESSO: Link de senha só para conta de organizador.';
  elsif not exists (
    select 1 from public.organizer_profiles op
    where op.user_id = p_target_user_id and op.status = 'ativo'
  ) then
    raise exception 'ORG_CONVITE: Organizador não está ativo.';
  end if;

  if not public.consume_rate_limit(
    'org-invite:admin-day',
    encode(sha256(convert_to('byla-rate-limit:' || p_admin::text, 'UTF8')), 'hex'),
    30,
    86400
  ) then
    raise exception 'ORG_LIMITE: Limite de convites do dia atingido.';
  end if;

  if p_kind = 'convite' then
    insert into public.organizer_invites (kind, token_hash, label, request_id, created_by, expires_at, event_id)
    values ('convite', p_token_hash, v_label, p_request_id, p_admin, now() + interval '7 days', p_event_id)
    returning id into v_id;

    if p_request_id is not null then
      update public.organizer_signup_requests r
      set status = 'convidada', handled_by = p_admin, handled_at = now()
      where r.id = p_request_id;
    end if;

    perform public.log_audit(
      p_admin, 'convite_gerado', p_event_id, null, null,
      case when p_event_id is null then jsonb_build_object('kind', 'convite')
           else jsonb_build_object('kind', 'convite', 'com_evento', true) end
    );
  else
    -- Só um link de senha ativo por organizador.
    update public.organizer_invites i
    set revoked_at = now(), revoked_by = p_admin
    where i.kind = 'redefinir_senha' and i.target_user_id = p_target_user_id
      and i.used_at is null and i.revoked_at is null and i.expires_at > now();

    insert into public.organizer_invites (kind, token_hash, target_user_id, created_by, expires_at)
    values ('redefinir_senha', p_token_hash, p_target_user_id, p_admin, now() + interval '24 hours')
    returning id into v_id;

    perform public.log_audit(
      p_admin, 'link_senha_gerado', null, null, p_target_user_id,
      jsonb_build_object('kind', 'redefinir_senha')
    );
  end if;

  return v_id;
end;
$$;
-- @@end create_organizer_invite

drop function public.list_organizer_invites(uuid);

create function public.list_organizer_invites(p_admin uuid)
returns table (
  id uuid,
  kind text,
  label text,
  status text,
  expires_at timestamptz,
  used_at timestamptz,
  used_by_public_name text,
  created_at timestamptz,
  event_id uuid,
  event_name text
)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.staff_is_admin(p_admin) then
    raise exception 'ORG_ACESSO: Acesso negado.';
  end if;
  return query
  select
    i.id,
    i.kind,
    i.label,
    case
      when i.revoked_at is not null then 'revogado'
      when i.used_at is not null then 'usado'
      when i.expires_at <= now() then 'vencido'
      else 'ativo'
    end,
    i.expires_at,
    i.used_at,
    op.public_name,
    i.created_at,
    i.event_id,
    ev.name
  from public.organizer_invites i
  left join public.organizer_profiles op on op.user_id = i.used_by
  left join public.events ev on ev.id = i.event_id
  order by i.created_at desc, i.id
  limit 200;
end;
$$;

-- 4) Aceite do convite: PIX opcional e evento da casa -------------------------------------

drop function public.accept_organizer_invite(text, uuid, text, text, text, text, text, text, text, text);

-- Devolve o id do evento atribuído (ou null). PIX: as 4 juntas ou nenhuma.
-- @@accept_organizer_invite
create function public.accept_organizer_invite(
  p_token_hash text,
  p_user_id uuid,
  p_full_name text,
  p_public_name text,
  p_phone text,
  p_terms_version text,
  p_pix_key_type text default null,
  p_pix_key text default null,
  p_pix_holder_name text default null,
  p_pix_holder_document text default null
)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_invite public.organizer_invites%rowtype;
  v_email text;
  v_has_pix boolean;
  v_event_id uuid;
begin
  select * into v_invite
  from public.organizer_invites i
  where i.token_hash = p_token_hash and i.kind = 'convite'
  for update;

  if not found or v_invite.used_at is not null or v_invite.revoked_at is not null
     or v_invite.expires_at <= now() or not public.organizer_area_enabled() then
    raise exception 'ORG_CONVITE: Convite inválido.';
  end if;
  if v_invite.email_verified_at is null or v_invite.email_code_email is null then
    raise exception 'ORG_EMAIL: E-mail não confirmado.';
  end if;

  select lower(u.email) into v_email from auth.users u where u.id = p_user_id;
  if v_email is null or v_email <> v_invite.email_code_email then
    raise exception 'ORG_EMAIL: E-mail da conta diferente do confirmado.';
  end if;

  v_has_pix := coalesce(p_pix_key_type, p_pix_key, p_pix_holder_name, p_pix_holder_document) is not null;
  if p_terms_version is null or char_length(p_terms_version) not between 8 and 20
     or (v_has_pix and public.pix_details_problem(
           p_pix_key_type, btrim(p_pix_key), p_pix_holder_name, p_pix_holder_document
         ) is not null) then
    raise exception 'ORG_DADOS: Dados inválidos.';
  end if;

  begin
    insert into public.organizer_profiles (
      user_id, full_name, public_name, phone, pix_key_type, pix_key, pix_holder_name,
      pix_holder_document, terms_version, terms_accepted_at, invite_id
    ) values (
      p_user_id, btrim(p_full_name), btrim(p_public_name), p_phone,
      case when v_has_pix then p_pix_key_type end,
      case when v_has_pix then btrim(p_pix_key) end,
      case when v_has_pix then btrim(p_pix_holder_name) end,
      case when v_has_pix then p_pix_holder_document end,
      p_terms_version, now(), v_invite.id
    );
  exception when check_violation or not_null_violation or unique_violation then
    raise exception 'ORG_DADOS: Dados inválidos.';
  end;

  update public.organizer_invites i
  set used_at = now(), used_by = p_user_id,
      email_code_salt = null, email_code_hash = null, email_code_expires_at = null
  where i.id = v_invite.id;

  perform public.log_audit(p_user_id, 'convite_usado', null, null, p_user_id, jsonb_build_object('invite_id', v_invite.id));
  perform public.log_audit(p_user_id, 'conta_criada', null, null, p_user_id, '{}'::jsonb);

  -- Evento da casa escolhido pelo Admin: só se ainda estiver sem dono e não excluído.
  -- Senão segue sem atribuir (a conta é criada mesmo assim).
  if v_invite.event_id is not null then
    perform set_config('byla.organizer_flow', 'on', true);
    update public.events e
    set organizer_id = p_user_id, updated_at = now()
    where e.id = v_invite.event_id and e.organizer_id is null and e.deleted_at is null
    returning e.id into v_event_id;
    perform set_config('byla.organizer_flow', '', true);

    if v_event_id is not null then
      perform public.log_audit(
        v_invite.created_by, 'evento_dono_atribuido', v_event_id, null, p_user_id,
        jsonb_build_object('via', 'convite', 'invite_id', v_invite.id)
      );
    end if;
  end if;

  return v_event_id;
end;
$$;
-- @@end accept_organizer_invite

-- 5) Entrada direta logo depois do cadastro ----------------------------------------------------

-- Só o servidor (service_role), logo depois do aceite, com o hash do convite (prova de que
-- quem chama tem o link) e a sessão que ele mesmo acabou de abrir com a senha nova.
-- Uma vez por convite, até 10 minutos depois do aceite, só para sessão criada depois do
-- aceite. 'ok' | 'recusado'. Com p_device_token, lembra o aparelho por 30 dias.
-- @@verify_signup_session
create function public.verify_signup_session(
  p_token_hash text,
  p_user_id uuid,
  p_session_id uuid,
  p_device_token text default null,
  p_device_label text default null
)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_invite public.organizer_invites%rowtype;
  v_expires timestamptz := now() + interval '12 hours';
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_user_id is null or p_session_id is null then
    return 'recusado';
  end if;

  select * into v_invite
  from public.organizer_invites i
  where i.token_hash = p_token_hash and i.kind = 'convite'
  for update;

  if not found or v_invite.used_at is null or v_invite.used_by is distinct from p_user_id
     or v_invite.used_at <= now() - interval '10 minutes'
     or v_invite.signup_session_verified_at is not null
     or not public.organizer_is_active(p_user_id)
     or not public.login_code_eligible(p_user_id)
     or not exists (
       select 1 from auth.sessions s
       where s.id = p_session_id and s.user_id = p_user_id
         and s.created_at >= v_invite.used_at - interval '1 minute'
     ) then
    return 'recusado';
  end if;

  update public.organizer_invites i set signup_session_verified_at = now() where i.id = v_invite.id;

  if p_device_token is not null and p_device_token ~ '^[A-Za-z0-9_-]{43,128}$' then
    insert into public.trusted_devices (user_id, token_hash, label, expires_at)
    values (
      p_user_id,
      encode(sha256(convert_to(p_device_token, 'UTF8')), 'hex'),
      coalesce(nullif(left(btrim(coalesce(p_device_label, '')), 60), ''), 'Navegador'),
      now() + interval '30 days'
    );
    v_expires := now() + interval '30 days';
  end if;

  insert into public.verified_sessions (session_id, user_id, method, expires_at)
  values (p_session_id, p_user_id, 'cadastro', v_expires)
  on conflict (session_id) do update
    set user_id = excluded.user_id,
        method = excluded.method,
        verified_at = now(),
        expires_at = excluded.expires_at;
  return 'ok';
end;
$$;
-- @@end verify_signup_session

-- 6) Primeiro cadastro do PIX (depois do cadastro da conta) ------------------------------------

-- Código no e-mail (mesmo código da troca: issue_organizer_action_code 'pix_change') e
-- gravação imediata, porque não há chave anterior. Só quando o PIX está pendente; para
-- trocar uma chave existente continua valendo request_pix_change (com espera e Admin).
-- Erros de dados levantam exceção; erros do código voltam como status
-- ({status:'ok'} | {status:'invalido'|'bloqueado'|'expirado'}).
-- @@register_first_pix_key
create function public.register_first_pix_key(
  p_actor uuid, p_code text, p_pix_key_type text, p_pix_key text, p_holder_name text, p_holder_document text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_profile public.organizer_profiles%rowtype;
  v_code public.organizer_action_codes%rowtype;
  v_key text := btrim(coalesce(p_pix_key, ''));
  v_holder text := btrim(coalesce(p_holder_name, ''));
begin
  if not public.organizer_is_active(p_actor) then
    raise exception 'ORG_ACESSO: Conta sem acesso.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('org-action-code:' || p_actor::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('organizer_payout:' || p_actor::text, 0));

  if public.pix_details_problem(p_pix_key_type, v_key, v_holder, p_holder_document) is not null then
    raise exception 'ORG_DADOS: Dados inválidos.';
  end if;
  select * into v_profile from public.organizer_profiles op where op.user_id = p_actor for update;
  if v_profile.user_id is null or v_profile.pix_key_type is not null then
    raise exception 'ORG_ESTADO:estado';
  end if;

  if p_code is null or p_code !~ '^[0-9]{6}$' then
    return jsonb_build_object('status', 'invalido');
  end if;
  select * into v_code from public.organizer_action_codes c
  where c.user_id = p_actor and c.purpose = 'pix_change' and c.used_at is null
  order by c.created_at desc limit 1
  for update;
  if v_code.id is null or v_code.expires_at <= now() then
    return jsonb_build_object('status', 'expirado');
  end if;
  if v_code.code_hash <> encode(sha256(convert_to(v_code.code_salt || ':' || p_code, 'UTF8')), 'hex') then
    update public.organizer_action_codes c
    set attempts = c.attempts + 1,
        used_at = case when c.attempts + 1 >= 5 then now() end
    where c.id = v_code.id;
    return jsonb_build_object('status', case when v_code.attempts + 1 >= 5 then 'bloqueado' else 'invalido' end);
  end if;
  update public.organizer_action_codes c set used_at = now() where c.id = v_code.id;

  -- pix_key_changed_at marca a chave nova: o Admin vê o aviso de chave recente no repasse.
  update public.organizer_profiles op
  set pix_key_type = p_pix_key_type,
      pix_key = v_key,
      pix_holder_name = v_holder,
      pix_holder_document = p_holder_document,
      pix_key_changed_at = now(),
      updated_at = now()
  where op.user_id = p_actor and op.pix_key_type is null;

  perform public.log_audit(p_actor, 'pix_cadastrado', null, null, p_actor, '{}'::jsonb);
  return jsonb_build_object('status', 'ok');
end;
$$;
-- @@end register_first_pix_key

-- 7) Permissões ---------------------------------------------------------------------------------

revoke all on function public.organizer_pix_missing(uuid) from public, anon;
grant execute on function public.organizer_pix_missing(uuid) to authenticated, service_role;

revoke all on function public.event_sessions_guard_organizer_pix() from public, anon, authenticated, service_role;

revoke all on function public.create_organizer_invite(uuid, text, text, text, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_organizer_invite(uuid, text, text, text, uuid, uuid, uuid) to service_role;

revoke all on function public.list_organizer_invites(uuid) from public, anon, authenticated;
grant execute on function public.list_organizer_invites(uuid) to service_role;

revoke all on function public.accept_organizer_invite(text, uuid, text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.accept_organizer_invite(text, uuid, text, text, text, text, text, text, text, text) to service_role;

revoke all on function public.verify_signup_session(text, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.verify_signup_session(text, uuid, uuid, text, text) to service_role;

revoke all on function public.register_first_pix_key(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.register_first_pix_key(uuid, text, text, text, text, text) to service_role;
