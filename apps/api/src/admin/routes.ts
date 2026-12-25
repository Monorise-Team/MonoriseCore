/**
 * Katalog tras wejścia administracyjnego (`/core/admin/v1`): jedno źródło dla serwera i `openapi/core-admin-api.json`.
 * Nie ma go w `/core/v1/openapi.json`, więc klient produktów w `@monorise-team/sdk` tych tras nie zna.
 */
import {
  BillingProfile,
  BillingProfileResult,
  SUPPORT_ACCESS_REASON_MAX_LENGTH,
  SupportAccessEntry,
  UpdateBillingProfile,
} from "@core/contracts";
import {
  ADMIN_API_PREFIX,
  AdminOrganization,
  AdminOrganizationDetails,
  AdminSupportAccessGrant,
  CreateEmergencyAccessRequest,
  CreateSupportAccessEntry,
  EMERGENCY_ACCESS_MAX_HOURS,
  EMERGENCY_ACCESS_REQUEST_TTL_HOURS,
  EmergencyAccessRequest,
  OwnerMfaReset,
  ResetOwnerMfa,
} from "@core/contracts/admin";
import { z } from "zod";
import {
  ORGANIZATION_ID_PARAM,
  PAGE_PARAMETERS,
  SUPPORT_ACCESS_GRANT_ID_PARAM,
  type ParameterDefinition,
  type RouteDefinition,
  type RouteErrors,
  type TagDefinition,
} from "../routes.js";

export const ADMIN_TAGS: readonly TagDefinition[] = [
  {
    name: "Organizations",
    description: "Firmy: stan, domeny, Owner i dostęp do aplikacji, bez danych produktów (ADR-0040).",
  },
  { name: "Billing", description: "Rozliczenia firmy z Monorise: dane do faktury (ADR-0127)." },
  { name: "SupportAccess", description: "Zgody Ownerów na dostęp serwisowy i wejście w trybie wsparcia (ADR-0119)." },
  {
    name: "EmergencyAccess",
    description: "Dostęp awaryjny bez zgody Ownera: prośba jednego operatora i decyzja drugiego (ADR-0119).",
  },
];

const OrganizationSearch = z.string().trim().min(1).max(100);
export const OrganizationSearchFilter = z.object({ search: OrganizationSearch.optional() });

const PendingOnly = z.boolean().default(false);
export const EmergencyAccessFilter = z.object({
  pending: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .default(false),
});

export const AdminOrganizationList = z.array(AdminOrganization);
export const AdminSupportAccessGrantList = z.array(AdminSupportAccessGrant);
export const EmergencyAccessRequestList = z.array(EmergencyAccessRequest);

const EMERGENCY_REQUEST_ID_PARAM: ParameterDefinition = {
  name: "requestId",
  in: "path",
  required: true,
  description: "Identyfikator prośby o dostęp awaryjny (UUID v7).",
  schema: z.uuid(),
};

/** Wejście administracyjne nie ma ról: każdy zalogowany operator może to samo, a `403` to tylko zasada dwóch osób. */
const READ_ERRORS = {
  401: ["UNAUTHENTICATED"],
  422: ["VALIDATION_FAILED"],
  500: ["INTERNAL_ERROR"],
} as const satisfies RouteErrors;
const ORGANIZATION_ERRORS = { ...READ_ERRORS, 404: ["NOT_FOUND"] } as const satisfies RouteErrors;
const ACTION_ERRORS = { ...ORGANIZATION_ERRORS, 409: ["CONFLICT"] } as const satisfies RouteErrors;

export const ADMIN_ROUTES = {
  listOrganizations: {
    method: "GET",
    path: `${ADMIN_API_PREFIX}/organizations`,
    operationId: "listOrganizations",
    tag: "Organizations",
    summary: "Firmy",
    description:
      "Stronicowana lista firm od najnowszych: nazwa, stan, główna domena, liczba aktywnych kont i aplikacje. " +
      "`search` szuka fragmentu nazwy albo domeny, bez rozróżniania wielkości liter.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      {
        name: "search",
        in: "query",
        required: false,
        description: "Fragment nazwy albo domeny firmy (1–100 znaków).",
        schema: OrganizationSearch,
      },
      ...PAGE_PARAMETERS,
    ],
    dataSchemaName: "AdminOrganizationList",
    dataSchema: AdminOrganizationList,
    responseSchemaName: "AdminOrganizationListResponse",
    responseDescription: "Strona firm.",
    errors: READ_ERRORS,
  },
  getOrganization: {
    method: "GET",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}`,
    operationId: "getOrganization",
    tag: "Organizations",
    summary: "Szczegóły firmy",
    description: "Dane z listy oraz domeny, Owner (adres e-mail, stan konta i MFA) i termin usunięcia danych firmy.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM],
    dataSchemaName: "AdminOrganizationDetails",
    dataSchema: AdminOrganizationDetails,
    responseSchemaName: "AdminOrganizationDetailsResponse",
    responseDescription: "Szczegóły firmy.",
    errors: ORGANIZATION_ERRORS,
  },
  resetOwnerMfa: {
    method: "POST",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}/owner/mfa-reset`,
    operationId: "resetOwnerMfa",
    tag: "Organizations",
    summary: "Zresetuj MFA Ownera",
    description:
      "Po sprawdzeniu tożsamości usuwa Ownerowi aplikację z kodami, kody zapasowe i klucze dostępu oraz kończy " +
      "wszystkie sesje (ADR-0117). W tej samej transakcji powstaje wpis `account.mfa.owner_reset` ze sposobem " +
      "sprawdzenia tożsamości i e-mail do Ownera. `identityCheck` widzi firma, więc bez numerów dokumentów. " +
      "`409`, gdy Ownerem jest już ktoś inny, konto nie jest aktywne albo firma jest wstrzymana.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM],
    requestBodySchemaName: "ResetOwnerMfa",
    requestBodySchema: ResetOwnerMfa,
    requestBodyDescription: "Konto Ownera, którego tożsamość sprawdzono, i sposób sprawdzenia.",
    dataSchemaName: "OwnerMfaReset",
    dataSchema: OwnerMfaReset,
    responseSchemaName: "OwnerMfaResetResponse",
    responseDescription: "Co usunął reset.",
    errors: ACTION_ERRORS,
  },
  getBillingProfile: {
    method: "GET",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}/billing-profile`,
    operationId: "getBillingProfile",
    tag: "Billing",
    summary: "Dane do faktury firmy",
    description: "Dane, na które wystawiamy firmie fakturę (ADR-0127), albo `null`, dopóki nikt ich nie uzupełni.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM],
    dataSchemaName: "BillingProfileResult",
    dataSchema: BillingProfileResult,
    responseSchemaName: "BillingProfileResponse",
    responseDescription: "Dane do faktury albo `null`.",
    errors: ORGANIZATION_ERRORS,
  },
  updateBillingProfile: {
    method: "PUT",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}/billing-profile`,
    operationId: "updateBillingProfile",
    tag: "Billing",
    summary: "Zapisz dane do faktury firmy",
    description:
      "Zapisuje całe dane do faktury, np. przy podpisaniu umowy. Zasady pól są takie same jak w Portalu. W dzienniku " +
      "firmy powstaje wpis `billing.profile.updated` z nazwami zmienionych pól, bez samych danych.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM],
    requestBodySchemaName: "UpdateBillingProfile",
    requestBodySchema: UpdateBillingProfile,
    requestBodyDescription: "Całe dane do faktury.",
    dataSchemaName: "BillingProfile",
    dataSchema: BillingProfile,
    responseSchemaName: "UpdatedBillingProfileResponse",
    responseDescription: "Zapisane dane do faktury.",
    errors: ORGANIZATION_ERRORS,
  },
  listActiveSupportAccess: {
    method: "GET",
    path: `${ADMIN_API_PREFIX}/support-access`,
    operationId: "listActiveSupportAccess",
    tag: "SupportAccess",
    summary: "Działające zgody we wszystkich firmach",
    description: "Stronicowana lista zgód, które teraz działają, od najnowszych, także dostęp awaryjny.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [...PAGE_PARAMETERS],
    dataSchemaName: "AdminSupportAccessGrantList",
    dataSchema: AdminSupportAccessGrantList,
    responseSchemaName: "AdminSupportAccessGrantListResponse",
    responseDescription: "Strona działających zgód.",
    errors: READ_ERRORS,
  },
  listOrganizationSupportAccess: {
    method: "GET",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}/support-access`,
    operationId: "listOrganizationSupportAccess",
    tag: "SupportAccess",
    summary: "Zgody jednej firmy",
    description: "Stronicowana lista zgód firmy od najnowszych, także odwołanych i wygasłych.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [ORGANIZATION_ID_PARAM, ...PAGE_PARAMETERS],
    dataSchemaName: "AdminSupportAccessGrantList",
    dataSchema: AdminSupportAccessGrantList,
    responseSchemaName: "AdminSupportAccessGrantListResponse",
    responseDescription: "Strona zgód firmy.",
    errors: ORGANIZATION_ERRORS,
  },
  createSupportAccessEntry: {
    method: "POST",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}/support-access/{grantId}/entries`,
    operationId: "createSupportAccessEntry",
    tag: "SupportAccess",
    summary: "Wejdź do aplikacji w trybie wsparcia",
    description:
      "Wydaje jednorazowy bilet do jednej aplikacji z działającej zgody, ważny 60 sekund. MonoriseAdmin od razu " +
      "przekazuje go formularzem `POST` pod `/support/enter` serwera logowania. Każde wejście to wpis " +
      "`support_access.entered` w dzienniku firmy, a pierwsze przy danej zgodzie także e-mail do Ownera. Wejście " +
      "trwa najwyżej 12 godzin. Bez `Idempotency-Key`, bo Core nie zapisuje odpowiedzi z biletem. Zgoda, która nie " +
      "działa, albo wstrzymana firma: `409`; aplikacja spoza zgody: `422`.",
    auth: "bearer",
    idempotencyKey: false,
    successStatus: 201,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM, SUPPORT_ACCESS_GRANT_ID_PARAM],
    requestBodySchemaName: "CreateSupportAccessEntry",
    requestBodySchema: CreateSupportAccessEntry,
    requestBodyDescription: "Klucz aplikacji.",
    dataSchemaName: "SupportAccessEntry",
    dataSchema: SupportAccessEntry,
    responseSchemaName: "SupportAccessEntryResponse",
    responseDescription: "Jednorazowy bilet i koniec dostępu.",
    errors: ACTION_ERRORS,
  },
  endSupportAccess: {
    method: "DELETE",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}/support-access/{grantId}`,
    operationId: "endSupportAccess",
    tag: "SupportAccess",
    summary: "Zakończ dostęp przed terminem",
    description:
      "Kończy działającą zgodę, także awaryjną, gdy praca jest skończona. Trwające wejścia gasną najpóźniej po " +
      "5 minutach, a w dzienniku firmy powstaje wpis `support_access.revoked`.",
    auth: "bearer",
    successStatus: 204,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM, SUPPORT_ACCESS_GRANT_ID_PARAM],
    responseDescription: "Dostęp zakończony.",
    errors: ACTION_ERRORS,
  },
  listEmergencyAccessRequests: {
    method: "GET",
    path: `${ADMIN_API_PREFIX}/emergency-access`,
    operationId: "listEmergencyAccessRequests",
    tag: "EmergencyAccess",
    summary: "Prośby o dostęp awaryjny",
    description:
      "Stronicowana lista próśb ze wszystkich firm od najnowszych. `pending=true` zostawia czekające na decyzję.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      {
        name: "pending",
        in: "query",
        required: false,
        description: "Tylko prośby, które czekają na decyzję.",
        schema: PendingOnly,
      },
      ...PAGE_PARAMETERS,
    ],
    dataSchemaName: "EmergencyAccessRequestList",
    dataSchema: EmergencyAccessRequestList,
    responseSchemaName: "EmergencyAccessRequestListResponse",
    responseDescription: "Strona próśb o dostęp awaryjny.",
    errors: READ_ERRORS,
  },
  createEmergencyAccessRequest: {
    method: "POST",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}/emergency-access`,
    operationId: "createEmergencyAccessRequest",
    tag: "EmergencyAccess",
    summary: "Poproś o dostęp awaryjny",
    description:
      "Tylko atak, awaria z utratą danych albo nakaz sądu. Sama prośba nie daje dostępu: przez " +
      `${EMERGENCY_ACCESS_REQUEST_TTL_HOURS} godziny czeka na innego operatora. Dostęp trwa najwyżej ` +
      `${EMERGENCY_ACCESS_MAX_HOURS} godziny. Powód (do ${SUPPORT_ACCESS_REASON_MAX_LENGTH} znaków) zobaczy firma w ` +
      "dzienniku (`support_access.emergency_requested`), a po zatwierdzeniu także Owner w e-mailu.",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM],
    requestBodySchemaName: "CreateEmergencyAccessRequest",
    requestBodySchema: CreateEmergencyAccessRequest,
    requestBodyDescription: "Klucze aplikacji, czas dostępu w pełnych godzinach i powód.",
    dataSchemaName: "EmergencyAccessRequest",
    dataSchema: EmergencyAccessRequest,
    responseSchemaName: "EmergencyAccessRequestResponse",
    responseDescription: "Prośba, która czeka na decyzję.",
    errors: ACTION_ERRORS,
  },
  approveEmergencyAccessRequest: {
    method: "POST",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}/emergency-access/{requestId}/approve`,
    operationId: "approveEmergencyAccessRequest",
    tag: "EmergencyAccess",
    summary: "Zatwierdź prośbę o dostęp awaryjny",
    description:
      "Tylko inny operator niż ten, który prosi (`403`); pilnuje tego też baza. Od tej chwili działa dostęp " +
      "`EMERGENCY` (`grantId`) na czas z prośby, w dzienniku firmy jest wpis `support_access.emergency_granted` " +
      "z powodem, a Owner dostaje e-mail. Prośba rozstrzygnięta albo wygasła: `409`.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM, EMERGENCY_REQUEST_ID_PARAM],
    dataSchemaName: "EmergencyAccessRequest",
    dataSchema: EmergencyAccessRequest,
    responseSchemaName: "EmergencyAccessRequestResponse",
    responseDescription: "Zatwierdzona prośba z identyfikatorem dostępu.",
    errors: { ...ACTION_ERRORS, 403: ["PERMISSION_DENIED"] },
  },
  rejectEmergencyAccessRequest: {
    method: "POST",
    path: `${ADMIN_API_PREFIX}/organizations/{organizationId}/emergency-access/{requestId}/reject`,
    operationId: "rejectEmergencyAccessRequest",
    tag: "EmergencyAccess",
    summary: "Odrzuć prośbę o dostęp awaryjny",
    description:
      "Może to zrobić każdy operator, także ten, który prosi. W dzienniku firmy powstaje wpis " +
      "`support_access.emergency_rejected`. Prośba rozstrzygnięta albo wygasła: `409`.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM, EMERGENCY_REQUEST_ID_PARAM],
    dataSchemaName: "EmergencyAccessRequest",
    dataSchema: EmergencyAccessRequest,
    responseSchemaName: "EmergencyAccessRequestResponse",
    responseDescription: "Odrzucona prośba.",
    errors: ACTION_ERRORS,
  },
} as const satisfies Record<string, RouteDefinition>;

export const ADMIN_ROUTE_LIST: readonly RouteDefinition[] = Object.values(ADMIN_ROUTES);
