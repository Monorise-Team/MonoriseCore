import { describe, expect, it } from "vitest";
import {
  amrList,
  MFA_TOKEN_REFERENCE,
  mfaChangeMail,
  mfaTokenReference,
  normalizePasskeyName,
  sessionFactors,
  withAmr,
} from "@/server/mfa";
import { totpSecretFromUri } from "@/server/mfa-account";

const USER = "0193a5b2-7c3d-7e4f-8a1b-2c3d4e5f7a11";
const OTHER = "0193a5b2-7c3d-7e4f-8a1b-2c3d4e5f7a99";

describe("sessionFactors", () => {
  it("kod, kod zapasowy i klucz dostępu dają mfa", () => {
    expect(sessionFactors("/two-factor/verify-totp", USER, null)).toEqual({ mfa: true, amr: "pwd otp" });
    expect(sessionFactors("/two-factor/verify-backup-code", USER, null)).toEqual({ mfa: true, amr: "pwd otp" });
    expect(sessionFactors("/passkey/verify-authentication", USER, null)).toEqual({ mfa: true, amr: "pop" });
  });

  it("samo hasło i potwierdzenie adresu nie dają mfa", () => {
    expect(sessionFactors("/sign-in/email", USER, null)).toEqual({ mfa: false, amr: "pwd" });
    expect(sessionFactors("/verify-email", USER, null)).toEqual({ mfa: false, amr: "pwd" });
    expect(sessionFactors(undefined, USER, null)).toEqual({ mfa: false, amr: "pwd" });
  });

  it("hasło na konto z MFA daje mfa, bo taka sesja zostaje tylko na zaufanym urządzeniu", () => {
    expect(sessionFactors("/sign-in/email", USER, null, true)).toEqual({ mfa: true, amr: "pwd" });
    expect(sessionFactors("/verify-email", USER, null, true)).toEqual({ mfa: false, amr: "pwd" });
  });

  it("sesja w miejsce bieżącej zachowuje mfa tylko dla tego samego konta", () => {
    const current = { userId: USER, mfa: true, amr: "pwd pop" };
    expect(sessionFactors("/change-password", USER, current)).toEqual({ mfa: true, amr: "pwd pop" });
    expect(sessionFactors("/change-password", OTHER, current)).toEqual({ mfa: false, amr: "pwd" });
    expect(sessionFactors("/change-password", USER, { userId: USER, mfa: false })).toEqual({ mfa: false, amr: "pwd" });
  });
});

describe("mfaTokenReference", () => {
  it("znacznik MFA tylko dla sesji po drugim składniku", () => {
    expect(mfaTokenReference({ mfa: true })).toBe(MFA_TOKEN_REFERENCE);
    expect(mfaTokenReference({ mfa: false })).toBeUndefined();
    expect(mfaTokenReference({})).toBeUndefined();
  });
});

describe("amr", () => {
  it("lista do tokenu i dopisywanie metod bez powtórzeń", () => {
    expect(amrList("pwd otp")).toEqual(["pwd", "otp"]);
    expect(amrList("")).toEqual(["pwd"]);
    expect(amrList(undefined)).toEqual(["pwd"]);
    expect(withAmr("pwd", "pop")).toBe("pwd pop");
    expect(withAmr("pwd pop", "pop")).toBe("pwd pop");
  });
});

describe("normalizePasskeyName", () => {
  it("przycina, skraca do 60 znaków i odrzuca pustą nazwę", () => {
    expect(normalizePasskeyName("  MacBook   Anny ")).toBe("MacBook Anny");
    expect(normalizePasskeyName("x".repeat(80))).toHaveLength(60);
    expect(normalizePasskeyName("   ")).toBeNull();
    expect(normalizePasskeyName(42)).toBeNull();
  });
});

describe("mfaChangeMail", () => {
  it("nazywa klucz w treści, a brak nazwy opisuje słowami", () => {
    expect(mfaChangeMail({ kind: "passkey_added", name: "MacBook Anny" }).intro).toContain("„MacBook Anny”");
    expect(mfaChangeMail({ kind: "passkey_removed", name: null }).intro).toContain("bez nazwy");
    expect(mfaChangeMail({ kind: "backup_codes_regenerated" }).intro).toContain("Poprzednie kody przestały działać");
  });
});

describe("totpSecretFromUri", () => {
  it("czyta sekret z adresu otpauth://", () => {
    expect(totpSecretFromUri("otpauth://totp/Monorise:anna%40acme.test?secret=JBSWY3DPEHPK3PXP&issuer=Monorise")).toBe(
      "JBSWY3DPEHPK3PXP",
    );
    expect(totpSecretFromUri("nie-adres")).toBeNull();
  });
});
