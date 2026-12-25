import { describe, expect, it } from "vitest";
import {
  canSignIn,
  loginHintFromOAuthQuery,
  mayRefreshSession,
  needsAccountSelection,
  normalizeLoginHint,
  promptIncludes,
  signedOAuthQuery,
} from "@/server/account-chooser";

describe("reguły wyboru konta (ADR-0116)", () => {
  it("przyjmuje w login_hint tylko adres e-mail i porównuje go bez wielkości liter", () => {
    expect(normalizeLoginHint("  Anna@Acme.TEST ")).toBe("anna@acme.test");
    expect(normalizeLoginHint("anna")).toBeNull();
    expect(normalizeLoginHint("anna @acme.test")).toBeNull();
    expect(normalizeLoginHint(`${"a".repeat(250)}@acme.test`)).toBeNull();
    expect(normalizeLoginHint(["anna@acme.test"])).toBeNull();
    expect(loginHintFromOAuthQuery("client_id=kivotasks-web&login_hint=Anna%40Beta.test")).toBe("anna@beta.test");
    expect(loginHintFromOAuthQuery(undefined)).toBeNull();
  });

  it("czyta listę wartości prompt", () => {
    expect(promptIncludes("select_account consent", "select_account")).toBe(true);
    expect(promptIncludes("login", "select_account")).toBe(false);
    expect(promptIncludes(null, "select_account")).toBe(false);
  });

  it("pokazuje wybór przy kilku kontach albo gdy aplikacja wskazała inne konto niż aktywne", async () => {
    const count = (n: number) => async () => n;
    expect(
      await needsAccountSelection({ activeEmail: "anna@acme.test", loginHint: null, countBrowserAccounts: count(1) }),
    ).toBe(false);
    expect(
      await needsAccountSelection({ activeEmail: "anna@acme.test", loginHint: null, countBrowserAccounts: count(2) }),
    ).toBe(true);
    expect(
      await needsAccountSelection({
        activeEmail: "Anna@Acme.test",
        loginHint: "anna@acme.test",
        countBrowserAccounts: count(3),
      }),
    ).toBe(false);
    expect(
      await needsAccountSelection({
        activeEmail: "anna@acme.test",
        loginHint: "anna@beta.test",
        countBrowserAccounts: count(1),
      }),
    ).toBe(true);
  });

  it("przedłuża sesję tylko przy wejściu z produktu, które nie pokaże logowania ani wyboru konta", async () => {
    const enter = (query: Record<string, string>, accounts = 1, method = "GET") =>
      mayRefreshSession({ method, query, countBrowserAccounts: async () => accounts });
    expect(await enter({})).toBe(true);
    expect(await enter({ prompt: "login" })).toBe(false);
    expect(await enter({ prompt: "select_account" })).toBe(false);
    expect(await enter({ login_hint: "anna@acme.test" })).toBe(false);
    expect(await enter({}, 2)).toBe(false);
    expect(await enter({ request_uri: "urn:ietf:params:oauth:request_uri:abc" })).toBe(false);
    expect(await enter({}, 1, "POST")).toBe(false);
  });

  it("dopuszcza tylko aktywne konta w działających firmach", () => {
    expect(canSignIn({ accountStatus: "ACTIVE", organizationStatus: "ACTIVE" })).toBe(true);
    expect(canSignIn({ accountStatus: "ACTIVE", organizationStatus: "OFFBOARDING" })).toBe(true);
    expect(canSignIn({ accountStatus: "DEACTIVATED", organizationStatus: "ACTIVE" })).toBe(false);
    expect(canSignIn({ accountStatus: "ACTIVE", organizationStatus: "SUSPENDED" })).toBe(false);
    expect(canSignIn(null)).toBe(false);
  });

  it("z adresu strony bierze tylko parametry objęte podpisem", () => {
    const search = "client_id=kivo&ba_param=ba_param&ba_param=client_id&ba_param=exp&exp=1&sig=abc&extra=1";
    const signed = new URLSearchParams(signedOAuthQuery(search)!);
    expect(signed.get("client_id")).toBe("kivo");
    expect(signed.get("sig")).toBe("abc");
    expect(signed.get("extra")).toBeNull();
    expect(signedOAuthQuery("client_id=kivo")).toBeNull();
    expect(signedOAuthQuery("client_id=kivo&sig=abc")).toBeNull();
  });
});
