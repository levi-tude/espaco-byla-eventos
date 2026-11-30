-- Permite atribuir um organizador a um evento da casa (organizer_id nulo),
-- só pelo Admin, sem trocar aprovação nem abrir vendas. O gatilho passa a
-- aceitar unicamente a mudança de “sem dono” para “com dono” quando o fluxo
-- interno (byla.organizer_flow) está ligado. Continua recusando trocar de um
-- organizador para outro ou limpar o dono.
--
-- Sem DROP de tabela, sem DELETE, sem alteração de dados.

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
  return new;
end;
$$;
-- @@end events_guard_organizer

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
  'recebimento_fora_lancado'
]::text[]));

-- @@assign_house_event_organizer
create or replace function public.assign_house_event_organizer(
  p_admin uuid,
  p_event_id uuid,
  p_organizer_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_event public.events%rowtype;
begin
  if not public.staff_is_admin(p_admin) then
    raise exception 'ORG_ACESSO: Acesso negado.';
  end if;
  if p_event_id is null or p_organizer_id is null then
    raise exception 'ORG_DADOS: Dados inválidos.';
  end if;
  if not public.organizer_is_active(p_organizer_id) then
    raise exception 'ORG_ACESSO: Organizador não está ativo.';
  end if;

  select * into v_event
  from public.events e
  where e.id = p_event_id and e.deleted_at is null
  for update;
  if not found then
    raise exception 'ORG_DONO: Evento não encontrado.';
  end if;
  if v_event.organizer_id is not null then
    raise exception 'ORG_DONO: O dono do evento não muda.';
  end if;

  perform set_config('byla.organizer_flow', 'on', true);
  update public.events e
  set organizer_id = p_organizer_id, updated_at = now()
  where e.id = p_event_id and e.organizer_id is null and e.deleted_at is null;
  if not found then
    perform set_config('byla.organizer_flow', '', true);
    raise exception 'ORG_DONO: O dono do evento não muda.';
  end if;
  perform set_config('byla.organizer_flow', '', true);

  perform public.log_audit(
    p_admin, 'evento_dono_atribuido', p_event_id, null, p_organizer_id, '{}'::jsonb
  );
end;
$$;
-- @@end assign_house_event_organizer

revoke all on function public.assign_house_event_organizer(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.assign_house_event_organizer(uuid, uuid, uuid) to service_role;
