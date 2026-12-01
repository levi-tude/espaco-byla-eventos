import type { Metadata } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { forgetMyDeviceAction } from "@/app/organizador/conta/actions";
import { DevicesList, type RememberedDevice } from "@/components/auth/DevicesList";
import { OrganizerNoAccess } from "@/components/organizer/OrganizerNoAccess";
import { CancelPixChangeButton, PixChangeButton, PixSetupButton } from "@/components/organizer/PixChangeDialog";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { getActor } from "@/lib/auth/actor";
import { AREAS } from "@/lib/auth/area";
import { maskEmail } from "@/lib/auth/login-code";
import { eventDateFormatter } from "@/lib/datetime";
import { maskPixKey, maskTaxDocument, onlyDigits } from "@/lib/organizer/documents";
import { formatWaitUntil } from "@/lib/organizer/finance";
import { parsePixChangeState } from "@/lib/organizer/pix-change";
import { organizerAreaEnabled } from "@/lib/organizer/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { createServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Minha conta",
  robots: { index: false, follow: false },
};

const DEVICE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
const dateFormatter = eventDateFormatter({ dateStyle: "short" });

const PIX_TYPE_LABELS: Record<string, string> = {
  cpf: "CPF",
  cnpj: "CNPJ",
  email: "E-mail",
  telefone: "Celular",
  aleatoria: "Chave aleatória",
};

/** "(71) 90000-0001"; com o 55 do país na frente, tira o 55. */
function formatPhone(phone: string): string {
  let digits = onlyDigits(phone);
  if (digits.length > 11 && digits.startsWith("55")) digits = digits.slice(2);
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return digits;
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="py-3 first:pt-0 last:pb-0">
      <dt className="text-sm text-byla-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-base text-foreground">{children}</dd>
    </div>
  );
}

export default async function OrganizerAccountPage() {
  const actor = await getActor();
  if (actor?.kind !== "organizador") {
    return <OrganizerNoAccess areaEnabled={await organizerAreaEnabled()} />;
  }

  const supabase = await createServerClient();
  const deviceToken = (await cookies()).get(AREAS.organizador.deviceCookie)?.value;
  const [profileResult, devicesResult, userResult, pixStateResult] = await Promise.all([
    supabase
      .from("organizer_profiles")
      .select(
        "full_name, public_name, phone, pix_key_type, pix_key, pix_holder_name, pix_holder_document, terms_version, terms_accepted_at",
      )
      .eq("user_id", actor.userId)
      .maybeSingle(),
    supabase.rpc("list_my_devices", {
      p_current_token: deviceToken && DEVICE_TOKEN_PATTERN.test(deviceToken) ? deviceToken : null,
    }),
    supabase.auth.getUser(),
    createAdminClient().rpc("organizer_pix_change_state", { p_actor: actor.userId }),
  ]);

  const profile = profileResult.data;
  if (profileResult.error) console.error("[conta] Falha ao ler o perfil.", profileResult.error.code);
  if (pixStateResult.error) console.error("[conta] Falha ao ler a troca de chave PIX.", pixStateResult.error.code);
  const pixState = pixStateResult.error ? null : parsePixChangeState(pixStateResult.data);
  if (devicesResult.error) console.error("[conta] Falha ao listar os aparelhos.", devicesResult.error.code);

  // Só valores mascarados seguem para a página: a chave e o documento completos não saem do servidor.
  const account = profile
    ? {
        fullName: profile.full_name,
        publicName: profile.public_name,
        phone: formatPhone(profile.phone),
        email: maskEmail(userResult.data.user?.email),
        // PIX pendente: a conta foi criada sem PIX (as 4 colunas ficam nulas juntas).
        pix:
          profile.pix_key_type && profile.pix_key && profile.pix_holder_name && profile.pix_holder_document
            ? {
                type: PIX_TYPE_LABELS[profile.pix_key_type] ?? "Chave PIX",
                key: maskPixKey(profile.pix_key_type, profile.pix_key),
                holderName: profile.pix_holder_name,
                holderDocument: maskTaxDocument(onlyDigits(profile.pix_holder_document)),
              }
            : null,
        termsVersion: profile.terms_version,
        termsAcceptedAt: dateFormatter.format(new Date(profile.terms_accepted_at)),
      }
    : null;

  const devices: RememberedDevice[] = (devicesResult.data ?? []).map((device) => ({
    id: device.id,
    label: device.label,
    createdAt: device.created_at,
    lastUsedAt: device.last_used_at,
    expiresAt: device.expires_at,
    isCurrent: device.is_current,
  }));

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-10">
      <h1 className="font-display text-4xl tracking-wide text-foreground">Minha conta</h1>

      {!account ? (
        <Notice className="mt-6" tone="danger">
          Não foi possível carregar seus dados. Atualize a página.
        </Notice>
      ) : (
        <>
          <Card className="mt-6">
            <h2 className="text-lg font-semibold text-foreground">Seus dados</h2>
            <dl className="mt-3 divide-y divide-byla-border">
              <Item label="Nome">{account.fullName}</Item>
              <Item label="Nome público (aparece para os compradores)">{account.publicName}</Item>
              <Item label="WhatsApp">{account.phone}</Item>
              <Item label="E-mail">{account.email}</Item>
            </dl>
          </Card>

          <Card className="mt-4" id="pix">
            <h2 className="text-lg font-semibold text-foreground">Recebimento (PIX)</h2>
            {!account.pix ? (
              <div className="mt-3 grid gap-3">
                <Notice live={false} tone="warning" title="Falta cadastrar a sua chave PIX">
                  É para ela que vão os repasses das suas vendas. Sem a chave, você não consegue enviar eventos para
                  aprovação nem abrir as vendas. O titular precisa ser você ou a sua empresa.
                </Notice>
                <PixSetupButton />
              </div>
            ) : (
            <>
            <dl className="mt-3 divide-y divide-byla-border">
              <Item label={`Chave PIX (${account.pix.type})`}>{account.pix.key}</Item>
              <Item label="Titular da chave">{account.pix.holderName}</Item>
              <Item label="CPF/CNPJ do titular">{account.pix.holderDocument}</Item>
            </dl>
            <div className="mt-4 grid gap-3">
              {!pixState ? (
                <p className="text-sm text-byla-muted">
                  Não foi possível conferir pedidos de troca agora. Atualize a página para trocar a chave PIX.
                </p>
              ) : pixState.pending && pixState.requestId ? (
                <>
                  <Notice live={false} tone="info">
                    Troca pedida para a chave {pixState.newMasked ?? "nova"}.
                    {pixState.confirmAfter && formatWaitUntil(pixState.confirmAfter)
                      ? ` O Espaço confirma a partir de ${formatWaitUntil(pixState.confirmAfter)}.`
                      : ""}{" "}
                    Até lá, os repasses ficam na chave atual.
                  </Notice>
                  <CancelPixChangeButton requestId={pixState.requestId} />
                </>
              ) : (
                <>
                  {pixState.lastDecision?.status === "recusada" ? (
                    <Notice live={false} tone="warning">
                      O último pedido de troca foi recusado
                      {pixState.lastDecision.note ? `: ${pixState.lastDecision.note}` : "."}
                    </Notice>
                  ) : null}
                  <PixChangeButton />
                </>
              )}
            </div>
            </>
            )}
          </Card>

          <Card className="mt-4">
            <h2 className="text-lg font-semibold text-foreground">Termos do organizador</h2>
            <p className="mt-2 text-base text-foreground">
              Versão {account.termsVersion} · aceitos em {account.termsAcceptedAt}
            </p>
          </Card>
        </>
      )}

      <Card className="mt-4">
        <h2 className="text-lg font-semibold text-foreground">Meus aparelhos</h2>
        <p className="mb-4 mt-1 text-sm text-byla-muted">
          Aparelhos lembrados não pedem código por 30 dias. Esqueça os que você não usa mais.
        </p>
        {devicesResult.error ? (
          <Notice live={false} tone="danger">
            Não foi possível carregar seus aparelhos.
          </Notice>
        ) : (
          <DevicesList devices={devices} onForget={forgetMyDeviceAction} />
        )}
      </Card>
    </main>
  );
}
