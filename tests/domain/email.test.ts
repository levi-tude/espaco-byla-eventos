import { describe, expect, it } from "vitest";

import {
  BUYER_EMAIL_PATTERN,
  emailsMatch,
  isValidBuyerEmail,
  normalizeBuyerEmail,
  suggestEmailCorrection,
} from "@/lib/domain/email";

describe("validação de e-mail do comprador", () => {
  it("normaliza espaços e maiúsculas", () => {
    expect(normalizeBuyerEmail("  Glaucia@Gmail.COM ")).toBe(
      "glaucia@gmail.com",
    );
  });

  it("aceita e-mail no formato já usado no site", () => {
    expect(isValidBuyerEmail("comprador@example.com")).toBe(true);
    expect(BUYER_EMAIL_PATTERN.test("comprador@example.com")).toBe(true);
  });

  it.each([
    "sem-arroba",
    "glaucia@gmail",
    "a@b.c",
    "a b@exemplo.com",
    "nome@<gmail.com>",
    `${"a".repeat(65)}@exemplo.com`,
  ])("recusa %s", (value) => {
    expect(isValidBuyerEmail(value)).toBe(false);
  });

  it("confere a repetição do e-mail sem distinguir maiúsculas", () => {
    expect(emailsMatch("  Nome@Gmail.com ", "nome@gmail.com")).toBe(true);
    expect(emailsMatch("nome@gmail.com", "nome@hotmail.com")).toBe(false);
    expect(emailsMatch("", "")).toBe(false);
  });
});

describe("sugestão de domínio digitado errado", () => {
  it.each([
    ["fulana@gmial.com", "fulana@gmail.com"],
    ["fulana@gmal.com", "fulana@gmail.com"],
    ["fulana@gmai.com", "fulana@gmail.com"],
    ["fulana@gmail.con", "fulana@gmail.com"],
    ["fulana@gmail.co", "fulana@gmail.com"],
    ["fulana@hotmal.com", "fulana@hotmail.com"],
    ["fulana@outlook.con", "fulana@outlook.com"],
    ["fulana@yaho.com", "fulana@yahoo.com"],
    ["fulana@iclod.com", "fulana@icloud.com"],
    ["fulana@bol.con", "fulana@bol.com.br"],
  ])("sugere correção de %s", (typed, expected) => {
    expect(suggestEmailCorrection(typed)).toBe(expected);
  });

  it("não sugere quando o domínio já é conhecido", () => {
    expect(suggestEmailCorrection("fulana@gmail.com")).toBeNull();
    expect(suggestEmailCorrection("fulana@yahoo.com")).toBeNull();
    expect(suggestEmailCorrection("fulana@terra.com.br")).toBeNull();
  });

  it("não sugere um domínio qualquer só porque está longe dos conhecidos", () => {
    expect(
      suggestEmailCorrection("fulana@empresa-do-evento.com.br"),
    ).toBeNull();
  });
});
