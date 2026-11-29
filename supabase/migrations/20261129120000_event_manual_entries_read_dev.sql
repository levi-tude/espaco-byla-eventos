-- Recebido fora da plataforma: a leitura volta a incluir o admin_dev.
--
-- Na conta real do site, o login do próprio dono (Levi) é o admin_dev; o Admin (sem a marca de
-- desenvolvedor) é outra conta. A primeira versão da função (20261129100000) deixava só o Admin ler
-- e deixaria o dono sem ver os próprios lançamentos. Esta troca devolve a leitura ao admin_dev,
-- que continua sem poder gravar (record_event_manual_entry segue só com o Admin).
--
-- Mesmo acesso das outras telas de dinheiro do relatório (event_report_finance):
--   admin e admin_dev  leem tudo, com a conta de destino
--   dono do evento     lê linhas e totais, sem a conta de destino
--   secretaria, organizador de outro evento, anon e service_role: nada
--
-- Só troca o corpo de uma função (create or replace). Sem dados, sem tabela.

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
    -- Admin e admin_dev (a conta do dono do site, que só lê o financeiro). Secretaria não vê dinheiro.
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

revoke all on function public.event_manual_entries_report(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.event_manual_entries_report(uuid, uuid) to authenticated;
