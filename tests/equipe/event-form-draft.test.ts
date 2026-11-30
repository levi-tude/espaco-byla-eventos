// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  createEvent: vi.fn(),
  updateEvent: vi.fn(),
  createOrganizerEvent: vi.fn(),
  updateOrganizerEvent: vi.fn(),
  withdrawEventSubmission: vi.fn(),
  requestEventChange: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }) }));
vi.mock("@/app/equipe/eventos/actions", () => ({
  createEvent: mocks.createEvent,
  updateEvent: mocks.updateEvent,
}));
vi.mock("@/app/organizador/eventos/actions", () => ({
  createOrganizerEvent: mocks.createOrganizerEvent,
  updateOrganizerEvent: mocks.updateOrganizerEvent,
  withdrawEventSubmission: mocks.withdrawEventSubmission,
  requestEventChange: mocks.requestEventChange,
}));
vi.mock("@/components/equipe/CoverField", () => ({
  CoverField: ({
    defaultValue,
    onUrlChange,
    onPendingFileChange,
  }: {
    defaultValue: string | null;
    onUrlChange?: (url: string) => void;
    onPendingFileChange?: (pending: boolean) => void;
  }) =>
    createElement(
      "div",
      null,
      createElement("input", {
        defaultValue: defaultValue ?? "",
        name: "coverImageUrl",
        onChange: (event: { target: { value: string } }) => onUrlChange?.(event.target.value),
        type: "hidden",
      }),
      createElement(
        "button",
        { onClick: () => onPendingFileChange?.(true), type: "button" },
        "Simular arquivo local",
      ),
    ),
}));

import { EventForm } from "@/components/equipe/EventForm";
import { EVENT_FORM_DRAFT_DEBOUNCE_MS, eventFormDraftKey } from "@/lib/events/form-draft";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EVENT_ID = "00000000-0000-4000-8000-000000000099";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.useFakeTimers();
  mocks.createEvent.mockResolvedValue({ ok: true, data: { id: EVENT_ID } });
  mocks.updateEvent.mockResolvedValue({ ok: true, data: undefined });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  window.localStorage.clear();
});

async function render(props: Partial<Parameters<typeof EventForm>[0]> = {}) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(EventForm, { userId: USER_A, ...props })));
}

function pageText(): string {
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

function field(label: string): HTMLInputElement | HTMLTextAreaElement {
  const labelElement = [...container.querySelectorAll("label")].find(
    (item) => (item.textContent ?? "").trim() === label,
  );
  const input = labelElement?.htmlFor ? document.getElementById(labelElement.htmlFor) : null;
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) {
    throw new Error(`campo ${label} não encontrado em: ${pageText()}`);
  }
  return input;
}

function buttons(label: string): HTMLButtonElement[] {
  return [...container.querySelectorAll("button")].filter((b) => (b.textContent ?? "").trim() === label);
}

async function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

async function flushDraft() {
  await act(async () => {
    vi.advanceTimersByTime(EVENT_FORM_DRAFT_DEBOUNCE_MS + 20);
  });
}

async function remount(props: Partial<Parameters<typeof EventForm>[0]> = {}) {
  await act(async () => root.unmount());
  container.remove();
  await render(props);
}

describe("rascunho automático do EventForm", () => {
  it("depois de recarregar, oferece restaurar o que estava preenchido", async () => {
    await render();
    await type(field("Nome"), "A Loja Mágica de Brinquedos");
    await type(field("Local"), "Espaço Byla");
    await type(field("Descrição"), "História cheia de magia.");
    await type(field("Data e hora"), "2026-12-12T19:00");
    await flushDraft();

    await remount();
    expect(pageText()).toMatch(/Encontramos um rascunho salvo em /);
    expect(field("Nome").value).toBe("");

    await click(buttons("Restaurar")[0]);
    expect(field("Nome").value).toBe("A Loja Mágica de Brinquedos");
    expect(field("Local").value).toBe("Espaço Byla");
    expect(field("Descrição").value).toBe("História cheia de magia.");
    expect(field("Data e hora").value).toBe("2026-12-12T19:00");
    expect(pageText()).not.toMatch(/Encontramos um rascunho salvo/);
  });

  it("Descartar some com o rascunho e deixa o formulário em branco", async () => {
    await render();
    await type(field("Nome"), "A Loja Mágica de Brinquedos");
    await flushDraft();
    await remount();
    await click(buttons("Descartar")[0]);
    expect(field("Nome").value).toBe("");
    expect(window.localStorage.getItem(eventFormDraftKey(USER_A, "new")!)).toBeNull();

    await remount();
    expect(pageText()).not.toMatch(/Encontramos um rascunho salvo/);
  });

  it("outra conta no mesmo navegador não vê o rascunho", async () => {
    await render({ userId: USER_A });
    await type(field("Nome"), "A Loja Mágica de Brinquedos");
    await flushDraft();
    await remount({ userId: USER_B });
    expect(pageText()).not.toMatch(/Encontramos um rascunho salvo/);
    expect(field("Nome").value).toBe("");
  });

  it("salvar com sucesso apaga o rascunho", async () => {
    await render();
    await type(field("Nome"), "A Loja Mágica de Brinquedos");
    await type(field("Local"), "Espaço Byla");
    await type(field("Data e hora"), "2026-12-12T19:00");
    await type(field("Total de ingressos"), "80");
    await type(
      container.querySelector<HTMLInputElement>('[aria-label="Preço Inteira"]')!,
      "50,00",
    );
    await type(
      container.querySelector<HTMLInputElement>('[aria-label="Preço Meia-entrada"]')!,
      "25,00",
    );
    await flushDraft();
    expect(window.localStorage.getItem(eventFormDraftKey(USER_A, "new")!)).not.toBeNull();

    const form = container.querySelector("form")!;
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.createEvent).toHaveBeenCalled();
    expect(window.localStorage.getItem(eventFormDraftKey(USER_A, "new")!)).toBeNull();
    expect(mocks.push).toHaveBeenCalledWith(`/equipe/eventos/${EVENT_ID}`);
  });

  it("avisa ao sair com alterações e não avisa depois de descartar", async () => {
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    await render();
    expect(leave()).toBe(false);

    await type(field("Nome"), "A Loja Mágica de Brinquedos");
    expect(leave()).toBe(true);

    await flushDraft();
    await remount();
    await click(buttons("Descartar")[0]);
    expect(leave()).toBe(false);
  });

  it("arquivo de capa local não vai para o rascunho; depois avisa para escolher de novo", async () => {
    await render();
    await type(field("Nome"), "A Loja Mágica de Brinquedos");
    await click(buttons("Simular arquivo local")[0]);
    await flushDraft();
    const raw = window.localStorage.getItem(eventFormDraftKey(USER_A, "new")!) ?? "";
    expect(raw).toContain('"coverNeedsReselect":true');
    expect(raw).not.toContain("blob:");

    await remount();
    await click(buttons("Restaurar")[0]);
    expect(pageText()).toContain("A imagem da capa precisa ser escolhida de novo.");
  });

  it("não oferece rascunho quando o formulário está em análise", async () => {
    await render();
    await type(field("Nome"), "A Loja Mágica de Brinquedos");
    await flushDraft();
    await remount({
      inReview: true,
      event: {
        id: EVENT_ID,
        name: "Peça Y",
        venue: "Espaço Byla",
        description: "",
        ticketTypes: [],
        sessions: [],
        coverImageUrl: null,
      },
    });
    expect(pageText()).not.toMatch(/Encontramos um rascunho salvo/);
  });

  it("edição: recarregar a página não apaga o que foi mudado", async () => {
    const event = {
      id: EVENT_ID,
      name: "Peça Y",
      venue: "Espaço Byla",
      description: "Antiga.",
      ticketTypes: [],
      sessions: [],
      coverImageUrl: null,
    };
    await render({ event });
    await type(field("Nome"), "A Loja Mágica de Brinquedos");
    await type(field("Descrição"), "Nova descrição.");
    await flushDraft();
    expect(window.localStorage.getItem(eventFormDraftKey(USER_A, EVENT_ID)!)).not.toBeNull();
    expect(window.localStorage.getItem(eventFormDraftKey(USER_A, "new")!)).toBeNull();

    await remount({ event });
    expect(field("Nome").value).toBe("Peça Y");
    await click(buttons("Restaurar")[0]);
    expect(field("Nome").value).toBe("A Loja Mágica de Brinquedos");
    expect(field("Descrição").value).toBe("Nova descrição.");
  });
});
