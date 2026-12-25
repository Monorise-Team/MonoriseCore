import {
  DATA_REQUESTS_WRITE_SCOPE,
  EMPLOYEES_SYNC_SCOPE,
  RESOURCE_ROLES_WRITE_SCOPE,
  INVOICES_READ_SCOPE,
  USAGE_REPORT_SCOPE,
} from "@core/contracts";
import { describe, expect, it } from "vitest";
import { BASE_PRODUCT_MACHINE_SCOPES, expoGoRedirects, PRODUCT_MACHINE_SCOPES } from "@/server/oauth-clients";

describe("powrót z logowania do Expo Go", () => {
  it("dopisuje adres Expo Go tylko przy lokalnym Core", () => {
    expect(expoGoRedirects("http://localhost:3100")).toEqual(["exp://127.0.0.1:8081/--/oauth/callback"]);
    expect(expoGoRedirects("http://localhost:3100", "exp://10.0.2.2:8081/--/oauth/callback")).toEqual([
      "exp://10.0.2.2:8081/--/oauth/callback",
    ]);
    for (const authUrl of ["https://auth.staging.monorise.studio", "https://auth.monorise.studio"]) {
      expect(expoGoRedirects(authUrl, "exp://10.0.2.2:8081/--/oauth/callback")).toEqual([]);
    }
  });
});

describe("zakresy maszynowe produktów", () => {
  it("core:employees.sync nie należy do zakresów bazowych, które dostaje każdy produkt (ADR-0106)", () => {
    // Zakres nadaje tylko rejestracja klienta produktu kadrowego (hirahr-web w oauth-seed)
    expect(BASE_PRODUCT_MACHINE_SCOPES).not.toContain(EMPLOYEES_SYNC_SCOPE);
    // Zasób Core API musi go jednak dopuszczać, żeby hirahr-web mógł o niego prosić
    expect(PRODUCT_MACHINE_SCOPES).toContain(EMPLOYEES_SYNC_SCOPE);
  });

  it("core:resource_roles.write nie należy do zakresów bazowych, które dostaje każdy produkt (ADR-0109)", () => {
    // Zakres nadaje tylko rejestracja klienta KivoTasks (kivotasks-web w oauth-seed)
    expect(BASE_PRODUCT_MACHINE_SCOPES).not.toContain(RESOURCE_ROLES_WRITE_SCOPE);
    // Zasób Core API musi go jednak dopuszczać, żeby kivotasks-web mógł o niego prosić
    expect(PRODUCT_MACHINE_SCOPES).toContain(RESOURCE_ROLES_WRITE_SCOPE);
  });

  it("core:usage.report nie należy do zakresów bazowych, które dostaje każdy produkt (ADR-0121)", () => {
    // Zakres nadaje rejestracja klientów z plikami (kivotasks-web, hirahr-web i fynrafinance-web w oauth-seed)
    expect(BASE_PRODUCT_MACHINE_SCOPES).not.toContain(USAGE_REPORT_SCOPE);
    expect(PRODUCT_MACHINE_SCOPES).toContain(USAGE_REPORT_SCOPE);
  });

  it("core:invoices.read nie należy do zakresów bazowych, bo faktury czyta tylko FynraFinance (ADR-0127)", () => {
    expect(BASE_PRODUCT_MACHINE_SCOPES).not.toContain(INVOICES_READ_SCOPE);
    expect(PRODUCT_MACHINE_SCOPES).toContain(INVOICES_READ_SCOPE);
  });

  it("core:data_requests.write dostaje każdy produkt, bo każdy usuwa u siebie dane osoby (ADR-0120)", () => {
    expect(BASE_PRODUCT_MACHINE_SCOPES).toContain(DATA_REQUESTS_WRITE_SCOPE);
  });
});
