import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";

export const ORGANIZER_PIX_SETUP_HREF = "/organizador/conta#pix";

/** Aviso fixo enquanto a conta não tem chave PIX (envio e vendas ficam travados). */
export function OrganizerPixBanner({ className }: { className?: string }) {
  return (
    <Notice className={className} live={false} title="Cadastre sua chave PIX" tone="warning">
      <p>
        É para ela que vão os repasses das suas vendas. Sem a chave, você não consegue enviar eventos para aprovação
        nem abrir as vendas.
      </p>
      <ButtonLink className="mt-3" href={ORGANIZER_PIX_SETUP_HREF} variant="secondary">
        Cadastrar chave PIX
      </ButtonLink>
    </Notice>
  );
}

export type OrganizerWelcomeCardProps = {
  pixPending: boolean;
  /** Primeiro evento da conta (ex.: o evento ligado ao convite). Sem evento: "Criar evento". */
  firstEvent: { id: string; name: string } | null;
  className?: string;
};

/** Boas-vindas com os próximos passos: primeiro acesso ou conta ainda sem eventos. */
export function OrganizerWelcomeCard({ pixPending, firstEvent, className }: OrganizerWelcomeCardProps) {
  return (
    <Card className={className}>
      <h2 className="text-xl font-semibold text-foreground">Boas-vindas à ACDH Eventos!</h2>
      <p className="mt-1 text-base text-byla-muted">Sua conta está pronta. Os próximos passos são:</p>
      <ol className="mt-4 grid gap-4">
        <li className="grid gap-2">
          <p className="text-base text-foreground">
            <span className="font-semibold">1. Chave PIX.</span>{" "}
            {pixPending
              ? "Cadastre a chave que vai receber os repasses das suas vendas."
              : "Pronto: sua chave PIX está cadastrada."}
          </p>
          {pixPending ? (
            <div>
              <ButtonLink href={ORGANIZER_PIX_SETUP_HREF} variant="secondary">
                Cadastrar chave PIX
              </ButtonLink>
            </div>
          ) : null}
        </li>
        <li className="grid gap-2">
          <p className="text-base text-foreground">
            <span className="font-semibold">2. {firstEvent ? "Seu evento." : "Seu primeiro evento."}</span>{" "}
            {firstEvent
              ? `Abra “${firstEvent.name}” para conferir os dados, os ingressos e as vendas.`
              : "Crie o evento com data, local, capa e ingressos. A ACDH Eventos confere antes de abrir as vendas."}
          </p>
          <div>
            {firstEvent ? (
              <ButtonLink href={`/organizador/eventos/${firstEvent.id}`} variant="secondary">
                Abrir meu evento
              </ButtonLink>
            ) : (
              <ButtonLink href="/organizador/eventos/novo" variant="secondary">
                + Criar evento
              </ButtonLink>
            )}
          </div>
        </li>
        <li>
          <p className="text-base text-foreground">
            <span className="font-semibold">3. Vendas e portaria.</span> Acompanhe as vendas no painel do evento e,
            no dia, use a Portaria para conferir os ingressos na entrada.
          </p>
        </li>
      </ol>
    </Card>
  );
}
