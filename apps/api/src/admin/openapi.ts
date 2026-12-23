import {
  OrganizationStatus,
  DomainStatus,
  AccountStatus,
  ProductKey,
  SupportAccessKind,
  SupportAccessStatus,
} from "@core/contracts";
import { AdminOrganizationRef, EmergencyAccessStatus, OperatorRef } from "@core/contracts/admin";
import { describeApi, type OpenApiSpec } from "../openapi.js";
import { ADMIN_ROUTE_LIST, ADMIN_TAGS } from "./routes.js";

/** Opis wejścia administracyjnego (`openapi/core-admin-api.json`): źródło klienta dla MonoriseAdmin. */
export function buildAdminOpenApiDocument(): OpenApiSpec {
  return describeApi({
    title: "Monorise Core Admin API",
    summary: "Wejście administracyjne Core dla operatorów Monorise: firmy, dostęp serwisowy i awaryjny.",
    description:
      "Opis wygenerowany automatycznie z kodu, tylko dla MonoriseAdmin (ADR-0025, ADR-0040, ADR-0119). Operator jest " +
      "zawsze z tokenu, a firma ze ścieżki. Każda zmiana zostawia wpis w dzienniku firmy. Odpowiedzi mają kopertę " +
      "`{ data, meta, error }` (ADR-0044) i nagłówek `Cache-Control: no-store`.",
    routes: ADMIN_ROUTE_LIST,
    tags: ADMIN_TAGS,
    schemas: {
      AccountStatus,
      AdminOrganizationRef,
      DomainStatus,
      EmergencyAccessStatus,
      OperatorRef,
      OrganizationStatus,
      ProductKey,
      SupportAccessKind,
      SupportAccessStatus,
    },
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Token operatora JWT (EdDSA) z osobnego logowania operatorów, ważny 5 minut (ADR-0025).",
      },
    },
  });
}
