import {
  DATA_REQUESTS_WRITE_SCOPE,
  EMPLOYEES_SYNC_SCOPE,
  RESOURCE_ROLES_WRITE_SCOPE,
  SUPPORT_ENTER_SCOPE,
  USAGE_REPORT_SCOPE,
} from "@core/contracts";
import { describe, expect, it } from "vitest";
import { BASE_PRODUCT_MACHINE_SCOPES, PRODUCT_MACHINE_SCOPES } from "@/server/oauth-clients";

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

  it("core:support.enter nie należy do zakresów, które dostaje każdy produkt (ADR-0119)", () => {
    // Zakres nadaje tylko rejestracja klienta monorise-admin w oauth-seed
    expect(BASE_PRODUCT_MACHINE_SCOPES).not.toContain(SUPPORT_ENTER_SCOPE);
    expect(PRODUCT_MACHINE_SCOPES).toContain(SUPPORT_ENTER_SCOPE);
  });

  it("core:data_requests.write dostaje każdy produkt, bo każdy usuwa u siebie dane osoby (ADR-0120)", () => {
    expect(BASE_PRODUCT_MACHINE_SCOPES).toContain(DATA_REQUESTS_WRITE_SCOPE);
  });
});
