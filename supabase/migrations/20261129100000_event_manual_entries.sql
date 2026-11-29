-- Recebido fora da plataforma (pedido do Levi, 28/11/2026).
--
-- Dinheiro de um evento que NÃO passou pelo Mercado Pago (ex.: meia paga por Pix na porta, em
-- outra conta). Ele aparece no relatório do evento numa seção própria, com total separado e
-- um total geral. Não entra em repasse, taxa de serviço nem tarifa: essas contas seguem só
-- com o que foi pago na plataforma.
--
-- Migration ADITIVA (tabela nova, duas funções novas e uma ação nova no audit_log). Pode ser
-- aplicada antes ou depois do deploy do código: sem ela, a seção simplesmente não aparece e o
-- resto do relatório segue igual.
--
-- Não leva dado de nenhum evento: os lançamentos reais são inseridos à parte (fora do Git).
--
-- Acesso (só pelas funções abaixo; a tabela não tem leitura nem escrita direta):
--   event_manual_entries_report  só o Admin vê tudo (com a conta de destino); o dono do evento
--                                vê linhas e totais SEM a conta de destino; secretaria, a conta do
--                                desenvolvedor (admin_dev), organizador de outro evento, anon e
--                                service_role não veem.
--   record_event_manual_entry    só Admin (admin_dev também não). Lançamento imutável: correção é
--                                um novo lançamento do tipo "correcao" (valor com sinal) com motivo.
--
-- Voltar atrás (sem dados a preservar):
--   drop function if exists public.record_event_manual_entry(uuid, uuid, uuid, text, text, integer, text, text);
--   drop function if exists public.event_manual_entries_report(uuid, uuid);
--   drop table if exists public.event_manual_entries;

-- 1) Auditoria: ação nova ------------------------------------------------------------

alter table public.audit_log drop constraint if exists audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action = any (array[
  'convite_gerado', 'convite_revogado', 'convite_usado', 'link_senha_gerado', 'link_senha_pedido',
  'senha_redefinida_link', 'conta_criada', 'conta_suspensa', 'conta_reativada', 'conta_encerrada',
  'aparelhos_esquecidos', 'evento_criado', 'evento_enviado', 'evento_envio_desfeito',
  'evento_aprovado', 'evento_recusado', 'evento_alterado_pos_aprovacao', 'evento_excluido',
  'vendas_abertas', 'vendas_pausadas', 'pedido_estorno_criado', 'pedido_exclusao_criado',
  'pedido_mudanca_criado', 'pedido_atendido', 'pedido_recusado', 'pedido_cancelado',
  'tarifa_lancada', 'repasse_registrado', 'repasse_compensado', 'repasse_ajuste',
  'devolucao_recebida', 'devolucao_pendente', 'pix_troca_pedida', 'pix_troca_cancelada',
  'pix_troca_confirmada', 'pix_troca_recusada', 'relatorio_exportado',
  'recebimento_fora_lancado'
]::text[]));

-- 2) Tabela (só histórico: ninguém escreve direto, ninguém altera nem apaga) -----------

create table if not exists public.event_manual_entries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id),
  session_id uuid references public.event_sessions (id),
  kind text not null,
  description text not null,
  amount_cents integer not null,
  destination_account text not null,
  note text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint event_manual_entries_kind_check
    check (kind in ('diferenca_meia', 'meia_fora', 'correcao')),
  constraint event_manual_entries_description_check
    check (char_length(btrim(description)) between 3 and 140 and description !~ '[\r\n]'),
  constraint event_manual_entries_amount_check
    check (
      abs(amount_cents) <= 10000000
      and ((kind = 'correcao' and amount_cents <> 0) or (kind <> 'correcao' and amount_cents > 0))
    ),
  constraint event_manual_entries_account_check
    check (char_length(btrim(destination_account)) between 3 and 60 and destination_account !~ '[\r\n]'),
  constraint event_manual_entries_note_check
    check (
      (note is null or char_length(btrim(note)) between 1 and 300)
      and (kind <> 'correcao' or (note is not null and char_length(btrim(note)) >= 5))
    )
);

create index if not exists event_manual_entries_event_idx
  on public.event_manual_entries (event_id, created_at, id);

drop trigger if exists event_manual_entries_immutable on public.event_manual_entries;
create trigger event_manual_entries_immutable
  before update or delete on public.event_manual_entries
  for each row execute function public.reject_finance_record_change();
drop trigger if exists event_manual_entries_no_truncate on public.event_manual_entries;
create trigger event_manual_entries_no_truncate
  before truncate on public.event_manual_entries
  for each statement execute function public.reject_finance_record_change();

alter table public.event_manual_entries enable row level security;
revoke all on table public.event_manual_entries from public, anon, authenticated, service_role;

comment on table public.event_manual_entries is
  'Dinheiro do evento recebido fora da plataforma (histórico imutável). Sem leitura nem escrita direta: só por event_manual_entries_report e record_event_manual_entry. Não entra em repasse, taxa nem tarifa.';

-- 3) Leitura para o relatório ---------------------------------------------------------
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
    -- Só o Admin. Secretaria e a conta do desenvolvedor (admin_dev) não veem estes dados.
    if public.staff_finance_role(p_actor) is distinct from 'admin' then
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

-- 4) Lançar um recebimento (só Admin) --------------------------------------------------
-- @@record_event_manual_entry

create or replace function public.record_event_manual_entry(
  p_actor uuid,
  p_event_id uuid,
  p_session_id uuid,
  p_kind text,
  p_description text,
  p_amount_cents integer,
  p_account text,
  p_note text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_access text;
  v_description text := btrim(coalesce(p_description, ''));
  v_account text := btrim(coalesce(p_account, ''));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_id uuid;
begin
  if p_actor is null
     or p_actor is distinct from (select auth.uid())
     or not public.session_is_verified() then
    raise exception 'RELATORIO_ACESSO: Acesso não autorizado.';
  end if;
  v_access := public.actor_event_access(p_actor, p_event_id);
  if v_access is distinct from 'equipe' then
    raise exception 'RELATORIO_ACESSO: Acesso não autorizado.';
  end if;
  -- Só Admin grava; admin_dev recebe TAXA_DEV, secretaria recebe TAXA_ADMIN.
  perform public.assert_finance_admin(p_actor, true);

  if p_kind is null or p_kind not in ('diferenca_meia', 'meia_fora', 'correcao') then
    raise exception 'MANUAL_DADOS: Escolha o tipo do recebimento.';
  end if;
  if char_length(v_description) not between 3 and 140 or v_description ~ '[\r\n]' then
    raise exception 'MANUAL_DADOS: A descrição precisa ter de 3 a 140 caracteres, numa linha só.';
  end if;
  if p_amount_cents is null
     or abs(p_amount_cents) > 10000000
     or (p_kind = 'correcao' and p_amount_cents = 0)
     or (p_kind <> 'correcao' and p_amount_cents <= 0) then
    raise exception 'MANUAL_DADOS: Informe um valor válido.';
  end if;
  if char_length(v_account) not between 3 and 60 or v_account ~ '[\r\n]' then
    raise exception 'MANUAL_DADOS: Informe a conta de destino (de 3 a 60 caracteres).';
  end if;
  if v_note is not null and char_length(v_note) > 300 then
    raise exception 'MANUAL_DADOS: A observação pode ter até 300 caracteres.';
  end if;
  if p_kind = 'correcao' and (v_note is null or char_length(v_note) < 5) then
    raise exception 'MANUAL_DADOS: Explique a correção na observação (mínimo de 5 caracteres).';
  end if;
  if p_session_id is not null and not exists (
    select 1 from public.event_sessions s
    where s.id = p_session_id and s.event_id = p_event_id
  ) then
    raise exception 'MANUAL_DADOS: Sessão não encontrada neste evento.';
  end if;

  insert into public.event_manual_entries (
    event_id, session_id, kind, description, amount_cents, destination_account, note, created_by
  )
  values (
    p_event_id, p_session_id, p_kind, v_description, p_amount_cents, v_account, v_note, p_actor
  )
  returning id into v_id;

  -- Sem conta de destino, nome nem descrição no log: só tipo, valor e IDs.
  perform public.log_audit(
    p_actor,
    'recebimento_fora_lancado',
    p_event_id,
    null,
    null,
    jsonb_build_object('entry_id', v_id, 'kind', p_kind, 'amount_cents', p_amount_cents, 'session_id', p_session_id)
  );

  return v_id;
end;
$$;

-- @@end record_event_manual_entry

-- 5) Permissões: só a sessão autenticada ----------------------------------------------

revoke all on function public.event_manual_entries_report(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.record_event_manual_entry(uuid, uuid, uuid, text, text, integer, text, text) from public, anon, authenticated, service_role;

grant execute on function public.event_manual_entries_report(uuid, uuid) to authenticated;
grant execute on function public.record_event_manual_entry(uuid, uuid, uuid, text, text, integer, text, text) to authenticated;
