-- Inteira vendida fora da plataforma.
--
-- Aplicada em 14/12/2026 no projeto Espaço Byla Eventos (rlzyjlrcasqbjztgbgit),
-- com aprovação do Levi.
--
-- O fechamento ainda trata uma meia_fora cuja descrição diz "inteira" como
-- inteira na tela: dois lançamentos antigos dependem disso e as linhas são
-- imutáveis.
--
-- Só alarga o tipo permitido e a conferência da função de gravação.
-- Não muda quem lê, quem grava, nem apaga lançamento.

alter table public.event_manual_entries drop constraint if exists event_manual_entries_kind_check;
alter table public.event_manual_entries add constraint event_manual_entries_kind_check
  check (kind in ('diferenca_meia', 'meia_fora', 'inteira_fora', 'correcao'));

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

  if p_kind is null or p_kind not in ('diferenca_meia', 'meia_fora', 'inteira_fora', 'correcao') then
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

revoke all on function public.record_event_manual_entry(uuid, uuid, uuid, text, text, integer, text, text) from public, anon, authenticated, service_role;
grant execute on function public.record_event_manual_entry(uuid, uuid, uuid, text, text, integer, text, text) to authenticated;
