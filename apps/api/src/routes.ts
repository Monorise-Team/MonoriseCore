import {
  API_PREFIX,
  AppAccess,
  AuditActionFilter,
  AuditActorType,
  AuditLogEntry,
  AuditResourceIdFilter,
  AuditResourceTypeFilter,
  CalendarYear,
  CreateAppAccess,
  CreateEmployee,
  CreateInvitation,
  CreateNotification,
  CreateOrganizationDayOff,
  CreateOrganizationDomain,
  CreateProductResourceRole,
  CreateRole,
  CreateRoleAssignment,
  CreateUnit,
  DEFAULT_PAGE_LIMIT,
  DIRECTORY_READ_SCOPE,
  DirectoryCalendar,
  DirectoryEmployee,
  DirectoryOrganization,
  EVENTS_READ_SCOPE,
  EVENTS_PUBLISH_SCOPE,
  AUDIT_WRITE_SCOPE,
  EMPLOYEES_SYNC_SCOPE,
  HrCreateEmployee,
  HrUpdateEmployee,
  CreateProductAuditEntry,
  ProductAuditLogResult,
  PublishProductEventsRequest,
  PublishProductEventsResult,
  EventFeedPosition,
  MAX_EVENT_FEED_LIMIT,
  DEFAULT_EVENT_FEED_LIMIT,
  ProductEvent,
  DirectoryUnit,
  DirectoryUnitMember,
  Employee,
  Entitlement,
  EntitlementStatus,
  Health,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeyHeader,
  Invitation,
  InvitationStatus,
  IsoDatetime,
  MAX_DIRECTORY_FILTER_IDS,
  MAX_PAGE_LIMIT,
  MAX_PRODUCT_RESOURCE_ROLES_PER_RESOURCE,
  Me,
  NotificationCategoryKey,
  NotificationPreference,
  NotificationResult,
  NOTIFICATIONS_SEND_SCOPE,
  Organization,
  OrganizationCalendar,
  OrganizationDayOff,
  OrganizationDomain,
  OrganizationOwner,
  PageCursor,
  PageLimit,
  Permission,
  PERMISSIONS_READ_SCOPE,
  PERMISSIONS_REGISTER_SCOPE,
  PermissionSnapshot,
  ProductKey,
  PushDevice,
  ProductResourceRole,
  PutUnitMember,
  RegisterPermissionsRequest,
  RegisterPermissionsResult,
  RegisterPushDevice,
  RegisterRoleTemplatesRequest,
  RegisterRoleTemplatesResult,
  RESOURCE_ROLES_WRITE_SCOPE,
  ResourceRoleId,
  Role,
  RoleAssignment,
  SetOrganizationMfaRequirement,
  TransferOrganizationOwner,
  Unit,
  UnitMember,
  UnitStatus,
  UnsubscribeNotificationResult,
  UpdateBillingProfile,
  UpdateEmployee,
  UpdateNotificationPreference,
  UpdateOrganization,
  UpdateRole,
  UpdateUnit,
  AnonymizeEmployee,
  BillingProfile,
  BillingProfileResult,
  ClaimDataDeletionResult,
  ClaimDataExportResult,
  CompleteDataExportPart,
  CompleteDataRequest,
  CompletedDataExportPart,
  CreateDataExportFile,
  CreateSupportAccessGrant,
  DATA_REQUESTS_WRITE_SCOPE,
  DataExport,
  DataExportDownload,
  DataExportFileUpload,
  DataRequest,
  Invoice,
  InvoiceFile,
  InvoiceFileDownload,
  INVOICES_READ_SCOPE,
  OrganizationUsage,
  ProductInvoice,
  ReportUsage,
  SupportAccessGrant,
  USAGE_REPORT_SCOPE,
  UsageStatus,
  VerifyOrganizationDomain,
  type ErrorCode,
} from "@core/contracts";
import { z } from "zod";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type RouteTag =
  | "System"
  | "People"
  | "Invitations"
  | "Organization"
  | "Billing"
  | "Structure"
  | "Permissions"
  | "Roles"
  | "AppAccess"
  | "Audit"
  | "Directory"
  | "Events"
  | "Notifications"
  // Tylko w wejściu administracyjnym (`admin/routes.ts`)
  | "Organizations"
  | "SupportAccess"
  | "EmergencyAccess";

export type RouteAuth = false | "bearer" | { scheme: "productOAuth"; scopes: readonly string[] };

export interface TagDefinition {
  name: RouteTag;
  description: string;
}

export const TAGS: readonly TagDefinition[] = [
  { name: "System", description: "Stan usługi i opis OpenAPI." },
  { name: "People", description: "Pracownicy i konta; tu także dane zalogowanego konta." },
  { name: "Invitations", description: "Zaproszenia pracowników do aktywacji konta INVITED (ADR-0021)." },
  {
    name: "Organization",
    description: "Firma zalogowanego użytkownika, jej dane, domeny e-mail oraz przekazanie roli Ownera.",
  },
  {
    name: "Billing",
    description: "Rozliczenia firmy z Monorise: dane do faktury i faktury z numerem KSeF (ADR-0127).",
  },
  { name: "Structure", description: "Jednostki organizacyjne (oddziały, działy, zespoły) i ich członkowie." },
  { name: "Permissions", description: "Rejestr uprawnień oraz migawka uprawnień dla produktów (ADR-0036)." },
  {
    name: "Roles",
    description: "Role firmowe, gotowe szablony ról i przypisania ról z zakresem (ADR-0033, ADR-0035).",
  },
  {
    name: "AppAccess",
    description: "Dostęp firm do produktów (Entitlements) oraz włączanie aplikacji pracownikom (AppAccess, ADR-0035).",
  },
  {
    name: "Audit",
    description: "Centralny dziennik zdarzeń firmy (ADR-0039).",
  },
  {
    name: "Directory",
    description:
      "Katalog danych firmy, pracowników i członkostw w jednostkach dla serwerów produktów (token maszynowy).",
  },
  {
    name: "Events",
    description: "Kanał zdarzeń Core dla serwerów produktów (token maszynowy), do czasu EventBridge i SQS.",
  },
  {
    name: "Notifications",
    description: "Wspólny moduł powiadomień e-mail produktów, preferencje odbiorców i wypisywanie RFC 8058 (ADR-0048).",
  },
];

export type SuccessStatus = 200 | 201 | 202 | 204;
export type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500;
export type RouteErrors = Partial<Record<ErrorStatus, readonly ErrorCode[]>>;

export interface ParameterDefinition {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  description: string;
  schema: z.ZodType;
}

export interface RouteDefinition {
  method: HttpMethod;
  /** Ścieżka w formacie OpenAPI (np. `/core/v1/units/{unitId}`). */
  path: string;
  operationId: string;
  tag: RouteTag;
  summary: string;
  description?: string;
  auth: RouteAuth;
  /** Kod odpowiedzi sukcesu. */
  successStatus: SuccessStatus;
  /** Czy odpowiedź sukcesu jest owinięta w kopertę `{ data, meta, error }` (nie dotyczy 204). */
  envelope: boolean;
  /** Typ treści odpowiedzi, gdy operacja zwraca wyłącznie dokument HTML (np. strona potwierdzenia wypisania). */
  responseContentType?: "application/json" | "text/html";
  /** Czy operacja oprócz JSON może zwrócić stronę HTML przy nagłówku `Accept: text/html`. */
  htmlResponse?: boolean;
  /** Czy odpowiedź listy używa stronicowania kursorowego (`meta.nextCursor`). */
  paginated?: boolean;
  /** Czy odpowiedź listy używa koperty listy (`meta.nextCursor`) bez stronicowania kursorowego (`limit`/`cursor`). */
  listEnvelope?: boolean;
  /** Parametry ścieżki (`path`) i zapytania (`query`). */
  parameters?: readonly ParameterDefinition[];
  /** Nazwa i schemat treści żądania (dla POST/PUT/PATCH). */
  requestBodySchemaName?: string;
  requestBodySchema?: z.ZodType;
  requestBodyDescription?: string;
  /** Nazwa schematu danych w `components/schemas` (brak przy 204). */
  dataSchemaName?: string;
  dataSchema?: z.ZodType;
  /** Nazwa schematu odpowiedzi w `components/schemas` dla odpowiedzi z kopertą (np. `MeResponse`). */
  responseSchemaName?: string;
  responseDescription: string;
  errors: RouteErrors;
  /**
   * `false`, gdy uwierzytelniona operacja POST nie przyjmuje nagłówka `Idempotency-Key`, bo ma własną idempotencję
   * w treści (np. `id` każdego zdarzenia w paczce, która może dotyczyć wielu firm) albo zwraca jednorazowy sekret,
   * którego Core nie zapisuje (bilet wejścia wsparcia).
   */
  idempotencyKey?: false;
}

/** Dokument OpenAPI 3.1 zwracany przez `GET /core/v1/openapi.json` bez koperty `{ data, meta, error }`. */
export const OpenApiDocument = z
  .object({
    openapi: z.string(),
    info: z.looseObject({
      title: z.string(),
      version: z.string(),
    }),
    paths: z.record(z.string(), z.unknown()),
  })
  .loose();

export const EmployeeList = z.array(Employee);
export const InvitationList = z.array(Invitation);
export const UnitList = z.array(Unit);
export const UnitMemberList = z.array(UnitMember);
export const PermissionList = z.array(Permission);
export const RoleList = z.array(Role);
export const RoleAssignmentList = z.array(RoleAssignment);
export const ProductResourceRoleList = z.array(ProductResourceRole);
export const EntitlementList = z.array(Entitlement);
export const AppAccessList = z.array(AppAccess);
export const DirectoryUnitList = z.array(DirectoryUnit);
export const DirectoryUnitMemberList = z.array(DirectoryUnitMember);
export const DirectoryEmployeeList = z.array(DirectoryEmployee);
export const ProductEventList = z.array(ProductEvent);
export const AuditLogEntryList = z.array(AuditLogEntry);
export const NotificationPreferenceList = z.array(NotificationPreference);
export const DataRequestList = z.array(DataRequest);
export const InvoiceList = z.array(Invoice);
export const DataExportList = z.array(DataExport);
export const SupportAccessGrantList = z.array(SupportAccessGrant);
export const OrganizationUsageList = z.array(OrganizationUsage);

const UuidParam = z.uuid();
const RepeatableUuidParam = z.array(z.uuid()).max(MAX_DIRECTORY_FILTER_IDS);
const IncludeDeprecatedParam = z.boolean().default(false);
const IncludeTemplatesParam = z.boolean().default(true);
const IncludeArchivedParam = z.boolean().default(false);
const IncludeRevokedParam = z.boolean().default(false);

const APP_ACCESS_ID_PARAM: ParameterDefinition = {
  name: "appAccessId",
  in: "path",
  required: true,
  description: "Identyfikator wpisu dostępu konta do aplikacji (UUID v7).",
  schema: UuidParam,
};

const ROLE_ID_PARAM: ParameterDefinition = {
  name: "roleId",
  in: "path",
  required: true,
  description: "Identyfikator roli lub gotowego szablonu roli (UUID v7).",
  schema: UuidParam,
};

const ASSIGNMENT_ID_PARAM: ParameterDefinition = {
  name: "assignmentId",
  in: "path",
  required: true,
  description: "Identyfikator przypisania roli (UUID v7).",
  schema: UuidParam,
};

const RESOURCE_ID_QUERY_PARAM: ParameterDefinition = {
  name: "resourceId",
  in: "query",
  required: true,
  description: "Identyfikator zasobu produktu w formacie `<typ>:<id>` (np. `project:01a2...`, ADR-0109).",
  schema: ResourceRoleId,
};

const ACTOR_ACCOUNT_ID_QUERY_PARAM: ParameterDefinition = {
  name: "actorAccountId",
  in: "query",
  required: true,
  description: "Identyfikator aktywnego konta użytkownika w firmie, w imieniu którego działa produkt (UUID v7).",
  schema: UuidParam,
};

const PRODUCT_KEY_PARAM: ParameterDefinition = {
  name: "productKey",
  in: "path",
  required: true,
  description: "Klucz produktu zgodny z prefiksem kluczy uprawnień (np. `timotime`).",
  schema: ProductKey,
};

const UNIT_ID_PARAM: ParameterDefinition = {
  name: "unitId",
  in: "path",
  required: true,
  description: "Identyfikator jednostki organizacyjnej (UUID v7).",
  schema: UuidParam,
};

const EMPLOYEE_ID_PARAM: ParameterDefinition = {
  name: "employeeId",
  in: "path",
  required: true,
  description: "Identyfikator pracownika (UUID v7).",
  schema: UuidParam,
};

const DATA_REQUEST_ID_PARAM: ParameterDefinition = {
  name: "requestId",
  in: "path",
  required: true,
  description: "Identyfikator zlecenia danych (UUID v7) z `organization.employee.anonymized`.",
  schema: UuidParam,
};

const DATA_EXPORT_ID_PARAM: ParameterDefinition = {
  name: "exportId",
  in: "path",
  required: true,
  description: "Identyfikator eksportu danych firmy (UUID v7).",
  schema: UuidParam,
};

const DATA_EXPORT_FILE_ID_PARAM: ParameterDefinition = {
  name: "fileId",
  in: "path",
  required: true,
  description: "Identyfikator pliku archiwum eksportu (UUID v7).",
  schema: UuidParam,
};

export const INVOICE_ID_PARAM: ParameterDefinition = {
  name: "invoiceId",
  in: "path",
  required: true,
  description: "Identyfikator faktury (UUID v7).",
  schema: UuidParam,
};

export const INVOICE_FILE_PARAM: ParameterDefinition = {
  name: "file",
  in: "path",
  required: true,
  description: "Plik faktury: `pdf`, `xml` (faktura ustrukturyzowana) albo `upo` (poświadczenie odbioru z KSeF).",
  schema: InvoiceFile,
};

const INVITATION_ID_PARAM: ParameterDefinition = {
  name: "invitationId",
  in: "path",
  required: true,
  description: "Identyfikator zaproszenia pracownika (UUID v7).",
  schema: UuidParam,
};

const DOMAIN_ID_PARAM: ParameterDefinition = {
  name: "domainId",
  in: "path",
  required: true,
  description: "Identyfikator domeny firmy (UUID v7).",
  schema: UuidParam,
};

export const SUPPORT_ACCESS_GRANT_ID_PARAM: ParameterDefinition = {
  name: "grantId",
  in: "path",
  required: true,
  description: "Identyfikator zgody na dostęp serwisowy (UUID v7).",
  schema: UuidParam,
};

const DAY_OFF_ID_PARAM: ParameterDefinition = {
  name: "dayOffId",
  in: "path",
  required: true,
  description: "Identyfikator dnia wolnego firmy (UUID v7).",
  schema: UuidParam,
};

const CALENDAR_YEAR_PARAM: ParameterDefinition = {
  name: "year",
  in: "query",
  required: true,
  description: "Rok kalendarzowy w formacie czterocyfrowym (np. `2026`).",
  schema: CalendarYear,
};

export const ORGANIZATION_ID_PARAM: ParameterDefinition = {
  name: "organizationId",
  in: "path",
  required: true,
  description: "Identyfikator firmy (UUID v7).",
  schema: UuidParam,
};

const PUSH_DEVICE_ID_PARAM: ParameterDefinition = {
  name: "deviceId",
  in: "path",
  required: true,
  description: "Identyfikator zapisanego telefonu z odpowiedzi na jego zapis (nie identyfikator z Expo).",
  schema: z.uuid(),
};

const NOTIFICATION_CATEGORY_PARAM: ParameterDefinition = {
  name: "category",
  in: "path",
  required: true,
  description:
    "Klucz kategorii powiadomień z katalogu Core (np. `timotime.reminders`, `kivotasks.assignments`, `hirahr.leave`).",
  schema: NotificationCategoryKey,
};

const UNSUBSCRIBE_TOKEN_PARAM: ParameterDefinition = {
  name: "token",
  in: "path",
  required: true,
  description: "Podpisany token HMAC-SHA256 z linku wypisania z powiadomień (RFC 8058).",
  schema: z.string().min(1).max(1024),
};

export const PAGE_PARAMETERS: readonly ParameterDefinition[] = [
  {
    name: "limit",
    in: "query",
    required: false,
    description: `Liczba elementów na stronie (1–${MAX_PAGE_LIMIT}, domyślnie ${DEFAULT_PAGE_LIMIT}).`,
    schema: PageLimit,
  },
  {
    name: "cursor",
    in: "query",
    required: false,
    description: "Nieprzezroczysty kursor następnej strony z pola `meta.nextCursor`.",
    schema: PageCursor,
  },
];

/** Opcjonalny nagłówek `Idempotency-Key` dodawany automatycznie do wszystkich operacji `POST` w OpenAPI. */
export const IDEMPOTENCY_KEY_PARAMETER: ParameterDefinition = {
  name: IDEMPOTENCY_KEY_HEADER,
  in: "header",
  required: false,
  description:
    "Opcjonalny klucz powtórzenia (1–255 drukowalnych znaków ASCII, ważny 24 godziny). " +
    "Powtórzone żądanie z tym samym kluczem i treścią zwraca zapisaną odpowiedź z nagłówkiem " +
    "`Idempotency-Replayed: true` bez ponownego wykonania operacji; ten sam klucz z inną treścią zwraca `409 CONFLICT`.",
  schema: IdempotencyKeyHeader,
};

/** Zamienia ścieżkę OpenAPI (`/units/{unitId}`) na format Fastify (`/units/:unitId`). */
export function toFastifyPath(openApiPath: string): string {
  return openApiPath.replace(/\{([^}]+)\}/g, ":$1");
}

/** Zamienia ścieżkę Fastify (`/units/:unitId`) na format OpenAPI (`/units/{unitId}`). */
export function toOpenApiPath(fastifyPath: string): string {
  return fastifyPath.replace(/:([^/]+)/g, "{$1}");
}

/**
 * Czy ścieżka obsługuje nagłówek `Idempotency-Key` (wszystkie uwierzytelnione operacje `POST`:
 * z tokenem użytkownika `bearer` oraz maszynowym `productOAuth`; nie dotyczy publicznego wypisania RFC 8058).
 * Jedno źródło prawdy dla rejestracji tras w `server.ts`, opisu OpenAPI w `openapi.ts` i testów w `openapi.test.ts`.
 */
export function supportsIdempotencyKey(route: RouteDefinition): boolean {
  return route.method === "POST" && route.auth !== false && route.idempotencyKey !== false;
}

/**
 * Katalog publicznych ścieżek Core API.
 * Jedno źródło prawdy dla routingu w `server.ts` i generatora OpenAPI w `openapi.ts`.
 */
export const ROUTES = {
  getHealth: {
    method: "GET",
    path: `${API_PREFIX}/health`,
    operationId: "getHealth",
    tag: "System",
    summary: "Sprawdź stan Core API",
    description: "Publiczny punkt kontrolny do sprawdzania dostępności usługi. Nie wymaga tokenu dostępu.",
    auth: false,
    successStatus: 200,
    envelope: true,
    dataSchemaName: "Health",
    dataSchema: Health,
    responseSchemaName: "HealthResponse",
    responseDescription: "Core API działa poprawnie.",
    errors: {
      500: ["INTERNAL_ERROR"],
    },
  },
  getOpenApi: {
    method: "GET",
    path: `${API_PREFIX}/openapi.json`,
    operationId: "getOpenApi",
    tag: "System",
    summary: "Pobierz opis OpenAPI 3.1 Core API",
    description:
      "Zwraca wygenerowany z kodu dokument OpenAPI 3.1 w formacie JSON. " +
      "Wyjątek od standardu: odpowiedź to surowy dokument OpenAPI (bez koperty `{ data, meta, error }`), " +
      "dzięki czemu narzędzia i generatory SDK mogą go wczytać bezpośrednio.",
    auth: false,
    successStatus: 200,
    envelope: false,
    dataSchemaName: "OpenApiDocument",
    dataSchema: OpenApiDocument,
    responseDescription: "Dokument OpenAPI 3.1 w formacie JSON (bez koperty).",
    errors: {
      500: ["INTERNAL_ERROR"],
    },
  },
  getMe: {
    method: "GET",
    path: `${API_PREFIX}/me`,
    operationId: "getMe",
    tag: "People",
    summary: "Pobierz dane zalogowanego konta, pracownika i firmy",
    description:
      "Zwraca konto (wraz z informacją `isOwner`), przypisanego pracownika (z `workSchedule` oraz wyliczonym " +
      "`effectiveWorkSchedule`), skrócone dane firmy (`timeZone`, `defaultWorkSchedule`) oraz `apps` do przełącznika " +
      "aplikacji (ADR-0118): klucze produktów z aktywnym dostępem (Owner: wszystkie produkty firmy) i `portal`, gdy " +
      "osoba może otworzyć Portal (Owner albo choć jedno uprawnienie `core.*`).",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "Me",
    dataSchema: Me,
    responseSchemaName: "MeResponse",
    responseDescription: "Dane zalogowanego konta, pracownika i firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getOrganization: {
    method: "GET",
    path: `${API_PREFIX}/organization`,
    operationId: "getOrganization",
    tag: "Organization",
    summary: "Pobierz firmę zalogowanego użytkownika",
    description:
      "Zwraca firmę wynikającą z tokenu dostępu wraz z listą jej domen posortowaną według daty dodania. " +
      "Pola `verificationTxtName` i `verificationTxtValue` są zwracane wyłącznie dla domen w statusie " +
      "`PENDING` lub `FAILED` i tylko Ownerowi albo kontom z uprawnieniem `core.organization.manage` " +
      "w zakresie całej firmy.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "Organization",
    dataSchema: Organization,
    responseSchemaName: "OrganizationResponse",
    responseDescription: "Dane firmy wraz z listą domen.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  updateOrganization: {
    method: "PATCH",
    path: `${API_PREFIX}/organization`,
    operationId: "updateOrganization",
    tag: "Organization",
    summary: "Zmień dane firmy",
    description:
      "Aktualizuje edytowalne dane firmy (nazwę, strefę czasową IANA, np. `Europe/Warsaw`, i/lub domyślny harmonogram " +
      'pracy `defaultWorkSchedule`: minuty w dni tygodnia ISO `"1"`..`"7"`, wartości całkowite `0–1440`, albo `null`). ' +
      "Wymaga uprawnienia `core.organization.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    requestBodySchemaName: "UpdateOrganization",
    requestBodySchema: UpdateOrganization,
    requestBodyDescription: "Pola firmy do aktualizacji.",
    dataSchemaName: "Organization",
    dataSchema: Organization,
    responseSchemaName: "OrganizationResponse",
    responseDescription: "Zaktualizowane dane firmy wraz z listą domen.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  addOrganizationDomain: {
    method: "POST",
    path: `${API_PREFIX}/organization/domains`,
    operationId: "addOrganizationDomain",
    tag: "Organization",
    summary: "Dodaj domenę e-mail do firmy",
    description:
      "Dodaje niezweryfikowaną domenę (`PENDING`, weryfikacja rekordem DNS TXT, `isPrimary = false`) do firmy " +
      "i zwraca dane rekordu TXT do publikacji. Odrzuca darmowe skrzynki pocztowe i ich subdomeny " +
      "(`422 EMAIL_DOMAIN_NOT_ALLOWED`), domeny zweryfikowane (`VERIFIED`) przez jakąkolwiek firmę lub już " +
      "dodane w tej firmie (`409 CONFLICT` bez ujawniania właściciela, ADR-0019) oraz przekroczenie limitu 20 domen. " +
      "Zgodnie z zasadą „wygrywa weryfikacja” wiele firm może zgłosić niezweryfikowane roszczenie do tej samej " +
      "domeny. Wymaga uprawnienia `core.organization.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateOrganizationDomain",
    requestBodySchema: CreateOrganizationDomain,
    requestBodyDescription: "Nazwa nowej domeny e-mail firmy.",
    dataSchemaName: "OrganizationDomain",
    dataSchema: OrganizationDomain,
    responseSchemaName: "OrganizationDomainResponse",
    responseDescription: "Dodana domena firmy z instrukcją rekordu DNS TXT.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED", "EMAIL_DOMAIN_NOT_ALLOWED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  verifyOrganizationDomain: {
    method: "POST",
    path: `${API_PREFIX}/organization/domains/{domainId}/verify`,
    operationId: "verifyOrganizationDomain",
    tag: "Organization",
    summary: "Zweryfikuj domenę firmy rekordem DNS TXT",
    description:
      "Sprawdza rekord DNS TXT (`_monorise-verification.<domena>`) wskazanej domeny firmy (z limitem czasu 5 s) " +
      "albo — wyłącznie gdy `NODE_ENV` to `development` lub `test` oraz `CORE_DEV_TRUST_DOMAINS=1` — potwierdza ją " +
      "z `trustLocally: true`. Po potwierdzeniu usuwa konkurencyjne niezweryfikowane, niegłówne roszczenia innych " +
      "firm („wygrywa weryfikacja”), a dla głównej domeny przenosi firmę z `PENDING_VERIFICATION` do `ACTIVE`. " +
      "Brak pasującego rekordu utrwala `lastCheckedAt` i zwraca `422 VALIDATION_FAILED`. Domena zweryfikowana już " +
      "przez inną firmę albo `REVOKED` zwraca `409 CONFLICT`. Powtórzenie dla już zweryfikowanej domeny jest " +
      "idempotentne (`200`). Wymaga uprawnienia `core.organization.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [DOMAIN_ID_PARAM],
    requestBodySchemaName: "VerifyOrganizationDomain",
    requestBodySchema: VerifyOrganizationDomain,
    requestBodyDescription: "Opcje weryfikacji domeny (lokalne pominięcie DNS przez `trustLocally`).",
    dataSchemaName: "OrganizationDomain",
    dataSchema: OrganizationDomain,
    responseSchemaName: "OrganizationDomainResponse",
    responseDescription: "Zweryfikowana domena firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  deleteOrganizationDomain: {
    method: "DELETE",
    path: `${API_PREFIX}/organization/domains/{domainId}`,
    operationId: "deleteOrganizationDomain",
    tag: "Organization",
    summary: "Usuń niegłówną domenę firmy",
    description:
      "Trwale usuwa niegłówną i nieużywaną domenę firmy (zwalniając ją do ponownego użycia). Zwraca `409 CONFLICT`, " +
      "gdy domena jest domeną główną, ostatnią zweryfikowaną domeną firmy albo gdy jakikolwiek pracownik (`workEmail`), " +
      "konto (`normalizedEmail`) lub oczekujące zaproszenie używa adresu w tej domenie (ADR-0019). Wymaga uprawnienia " +
      "`core.organization.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 204,
    envelope: false,
    parameters: [DOMAIN_ID_PARAM],
    responseDescription: "Domena firmy została usunięta.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  setPrimaryOrganizationDomain: {
    method: "PUT",
    path: `${API_PREFIX}/organization/domains/{domainId}/primary`,
    operationId: "setPrimaryOrganizationDomain",
    tag: "Organization",
    summary: "Ustaw główną domenę firmy",
    description:
      "Ustawia wskazaną zweryfikowaną domenę jako główną domenę firmy (`isPrimary = true`), atomowo zdejmując flagę " +
      "z poprzedniej głównej domeny i przenosząc firmę z `PENDING_VERIFICATION` do `ACTIVE`, jeśli wciąż oczekiwała " +
      "na aktywację. Niezweryfikowana domena zwraca `409 CONFLICT`; powtórzenie dla bieżącej głównej domeny jest " +
      "idempotentne (`200`). Wymaga uprawnienia `core.organization.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [DOMAIN_ID_PARAM],
    dataSchemaName: "Organization",
    dataSchema: Organization,
    responseSchemaName: "OrganizationResponse",
    responseDescription: "Dane firmy ze zaktualizowaną główną domeną.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  transferOrganizationOwner: {
    method: "PUT",
    path: `${API_PREFIX}/organization/owner`,
    operationId: "transferOrganizationOwner",
    tag: "Organization",
    summary: "Przekaż rolę Ownera firmy innemu aktywnemu kontu",
    description:
      "Operacja wyłącznie dla bieżącego Ownera firmy. Docelowe konto musi być aktywnym kontem tej samej firmy " +
      "i nie może być już Ownerem. Poprzedni Owner zachowuje wyłącznie uprawnienia wynikające z nadanych ról.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    requestBodySchemaName: "TransferOrganizationOwner",
    requestBodySchema: TransferOrganizationOwner,
    requestBodyDescription: "Identyfikator docelowego konta nowego Ownera.",
    dataSchemaName: "OrganizationOwner",
    dataSchema: OrganizationOwner,
    responseSchemaName: "OrganizationOwnerResponse",
    responseDescription: "Identyfikator nowego Ownera firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  setOrganizationMfaRequirement: {
    method: "PUT",
    path: `${API_PREFIX}/organization/mfa-requirement`,
    operationId: "setOrganizationMfaRequirement",
    tag: "Organization",
    summary: "Włącz albo wyłącz wymóg MFA od wszystkich w firmie",
    description:
      "Przełącznik „Wymagaj MFA od wszystkich” (ADR-0117, pole `mfaRequiredForAll` firmy). Operacja wyłącznie " +
      "dla Ownera firmy. Po włączeniu każda osoba bez drugiego składnika w sesji przy najbliższym odświeżeniu " +
      "tokenu produktu dostaje `invalid_grant` z `mfa_required` i przy logowaniu musi ustawić MFA. Zmiana trafia " +
      "do dziennika firmy (`organization.mfa_requirement.changed`); ustawienie bieżącej wartości niczego nie zmienia.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    requestBodySchemaName: "SetOrganizationMfaRequirement",
    requestBodySchema: SetOrganizationMfaRequirement,
    requestBodyDescription: "Czy firma wymaga MFA od wszystkich.",
    dataSchemaName: "Organization",
    dataSchema: Organization,
    responseSchemaName: "OrganizationResponse",
    responseDescription: "Dane firmy z bieżącym wymogiem MFA.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getOrganizationCalendar: {
    method: "GET",
    path: `${API_PREFIX}/organization/calendar`,
    operationId: "getOrganizationCalendar",
    tag: "Organization",
    summary: "Pobierz roczny kalendarz dni wolnych firmy",
    description:
      "Zwraca posortowaną listę polskich świąt ustawowych (`STATUTORY`) i dni wolnych wyznaczonych przez firmę " +
      "(`COMPANY_DAY_OFF`, z polem `id`) w podanym roku oraz listę świąt ustawowych przypadających w sobotę " +
      "(`weekendHolidays`, podpowiedź dla Portalu z art. 130 § 2 KP, ADR-0107). Dostępny dla każdego aktywnego " +
      "pracownika firmy.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [CALENDAR_YEAR_PARAM],
    dataSchemaName: "OrganizationCalendar",
    dataSchema: OrganizationCalendar,
    responseSchemaName: "OrganizationCalendarResponse",
    responseDescription: "Roczny kalendarz dni wolnych firmy wraz ze świętami przypadającymi w sobotę.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getOrganizationUsage: {
    method: "GET",
    path: `${API_PREFIX}/organization/usage`,
    operationId: "getOrganizationUsage",
    tag: "Organization",
    summary: "Pobierz zużycie zasobów firmy i limity",
    description:
      "Zwraca zużycie każdego zasobu z limitem na firmę (dziś `storage.bytes`, miejsce na pliki wspólne dla " +
      "wszystkich produktów, ADR-0121): sumę, limit, stan (`OK`, `WARNING` od 80%, `EXCEEDED` od 100%) i podział na " +
      "produkty z datą ostatniego raportu. Wymaga uprawnienia `core.organization.manage` w zakresie całej firmy albo " +
      "roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "OrganizationUsageList",
    dataSchema: OrganizationUsageList,
    responseSchemaName: "OrganizationUsageListResponse",
    responseDescription: "Zużycie i limity zasobów firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getBillingProfile: {
    method: "GET",
    path: `${API_PREFIX}/organization/billing-profile`,
    operationId: "getBillingProfile",
    tag: "Billing",
    summary: "Pobierz dane do faktury",
    description:
      "Zwraca dane do faktury za Monorise (ADR-0127) albo `null`, dopóki nikt ich nie uzupełni. Wymaga " +
      "`core.billing.read` albo `core.billing.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "BillingProfileResult",
    dataSchema: BillingProfileResult,
    responseSchemaName: "BillingProfileResponse",
    responseDescription: "Dane do faktury albo `null`.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  updateBillingProfile: {
    method: "PUT",
    path: `${API_PREFIX}/organization/billing-profile`,
    operationId: "updateBillingProfile",
    tag: "Billing",
    summary: "Zapisz dane do faktury",
    description:
      "Zapisuje całe dane do faktury za Monorise (ADR-0127). `taxId` to NIP (10 cyfr z poprawną cyfrą kontrolną) " +
      "albo numer VAT UE z prefiksem kraju; spacje i myślniki Core usuwa, a `PL` przed NIP pomija. Wymaga " +
      "`core.billing.manage` w zakresie całej firmy albo roli Ownera. Wpis `billing.profile.updated` w dzienniku " +
      "podaje tylko nazwy zmienionych pól.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    requestBodySchemaName: "UpdateBillingProfile",
    requestBodySchema: UpdateBillingProfile,
    requestBodyDescription: "Całe dane do faktury.",
    dataSchemaName: "BillingProfile",
    dataSchema: BillingProfile,
    responseSchemaName: "UpdatedBillingProfileResponse",
    responseDescription: "Zapisane dane do faktury.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listInvoices: {
    method: "GET",
    path: `${API_PREFIX}/organization/invoices`,
    operationId: "listInvoices",
    tag: "Billing",
    summary: "Faktury za Monorise",
    description:
      "Stronicowana lista faktur firmy od ostatnio dodanej (ADR-0127). Kwoty są w najmniejszej jednostce waluty " +
      "i w korekcie są różnicą, więc mogą być ujemne. `amountDueMinor` i `paymentStatus` uwzględniają korekty, które " +
      "obniżyły kwotę. Wymaga `core.billing.read` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [...PAGE_PARAMETERS],
    dataSchemaName: "InvoiceList",
    dataSchema: InvoiceList,
    responseSchemaName: "InvoiceListResponse",
    responseDescription: "Strona faktur.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getInvoice: {
    method: "GET",
    path: `${API_PREFIX}/organization/invoices/{invoiceId}`,
    operationId: "getInvoice",
    tag: "Billing",
    summary: "Faktura za Monorise",
    description:
      "Zwraca jedną fakturę firmy (ADR-0127). Wymaga `core.billing.read` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [INVOICE_ID_PARAM],
    dataSchemaName: "Invoice",
    dataSchema: Invoice,
    responseSchemaName: "InvoiceResponse",
    responseDescription: "Faktura.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createInvoiceDownload: {
    method: "POST",
    path: `${API_PREFIX}/organization/invoices/{invoiceId}/files/{file}/download`,
    operationId: "createInvoiceDownload",
    tag: "Billing",
    summary: "Wystaw adres pobrania pliku faktury",
    description:
      "Zwraca krótkotrwały adres pobrania (5 minut, załącznik) pliku PDF, XML albo UPO (ADR-0127). Wymaga " +
      "`core.billing.read` w zakresie całej firmy albo roli Ownera. Operacja nie używa `Idempotency-Key`, żeby " +
      "wygasający link nie trafił do pamięci powtórzeń.",
    auth: "bearer",
    idempotencyKey: false,
    successStatus: 200,
    envelope: true,
    parameters: [INVOICE_ID_PARAM, INVOICE_FILE_PARAM],
    dataSchemaName: "InvoiceFileDownload",
    dataSchema: InvoiceFileDownload,
    responseSchemaName: "InvoiceFileDownloadResponse",
    responseDescription: "Krótkotrwały adres pobrania pliku.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createOrganizationDayOff: {
    method: "POST",
    path: `${API_PREFIX}/organization/days-off`,
    operationId: "createOrganizationDayOff",
    tag: "Organization",
    summary: "Dodaj dzień wolny firmy",
    description:
      "Wyznacza dodatkowy dzień wolny obowiązujący wszystkich pracowników firmy (ADR-0107), np. w zamian za święto " +
      "przypadające w sobotę. Zwraca `409 CONFLICT`, gdy podana data jest już dniem wolnym firmy, zapisuje wpis " +
      "w dzienniku (`organization.day_off.created`) i publikuje zdarzenie `organization.calendar.updated`. " +
      "Wymaga uprawnienia `core.organization.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateOrganizationDayOff",
    requestBodySchema: CreateOrganizationDayOff,
    requestBodyDescription: "Data (`RRRR-MM-DD`) oraz nazwa dnia wolnego firmy.",
    dataSchemaName: "OrganizationDayOff",
    dataSchema: OrganizationDayOff,
    responseSchemaName: "OrganizationDayOffResponse",
    responseDescription: "Utworzony dzień wolny firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  deleteOrganizationDayOff: {
    method: "DELETE",
    path: `${API_PREFIX}/organization/days-off/{dayOffId}`,
    operationId: "deleteOrganizationDayOff",
    tag: "Organization",
    summary: "Usuń dzień wolny firmy",
    description:
      "Usuwa wcześniej wyznaczony dzień wolny firmy (ADR-0107), zapisuje wpis w dzienniku " +
      "(`organization.day_off.deleted`) i publikuje zdarzenie `organization.calendar.updated`. " +
      "Wymaga uprawnienia `core.organization.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 204,
    envelope: false,
    parameters: [DAY_OFF_ID_PARAM],
    responseDescription: "Dzień wolny firmy został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listEmployees: {
    method: "GET",
    path: `${API_PREFIX}/employees`,
    operationId: "listEmployees",
    tag: "People",
    summary: "Lista pracowników firmy",
    description:
      "Zwraca stronicowaną listę pracowników firmy wynikającej z tokenu dostępu (kolejność utworzenia). Pole `mfa` " +
      "(czy konto ma drugi składnik i czy musi go mieć, ADR-0117) jest wypełnione tylko dla pracowników, którymi " +
      "wywołujący może zarządzać (Owner albo `core.employees.manage` w zakresie pracownika); dla pozostałych " +
      "i dla pracowników bez konta ma wartość `null`.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: PAGE_PARAMETERS,
    dataSchemaName: "EmployeeList",
    dataSchema: EmployeeList,
    responseSchemaName: "EmployeeListResponse",
    responseDescription: "Strona listy pracowników firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createEmployee: {
    method: "POST",
    path: `${API_PREFIX}/employees`,
    operationId: "createEmployee",
    tag: "People",
    summary: "Dodaj pracownika",
    description:
      "Tworzy pracownika firmy (może istnieć bez konta, ADR-0031). Opcjonalny służbowy adres e-mail (`workEmail`) " +
      "jest normalizowany, musi należeć do zweryfikowanej domeny firmy (nigdy darmowej skrzynki) i być unikalny w firmie. " +
      "Wymaga uprawnienia `core.employees.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateEmployee",
    requestBodySchema: CreateEmployee,
    requestBodyDescription: "Dane nowego pracownika.",
    dataSchemaName: "Employee",
    dataSchema: Employee,
    responseSchemaName: "EmployeeResponse",
    responseDescription: "Utworzony pracownik.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED", "EMAIL_DOMAIN_NOT_ALLOWED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  updateEmployee: {
    method: "PATCH",
    path: `${API_PREFIX}/employees/{employeeId}`,
    operationId: "updateEmployee",
    tag: "People",
    summary: "Zmień dane pracownika",
    description:
      "Aktualizuje imię, nazwisko, stanowisko, harmonogram pracy (`workSchedule`: minuty pracy w dni tygodnia ISO " +
      '`"1"`..`"7"`, wartości całkowite `0–1440`, albo `null` do wyczyszczenia) i — wyłącznie dla pracownika bez ' +
      "konta logowania — służbowy adres e-mail (`workEmail`, w zweryfikowanej domenie firmy i unikalny w firmie). " +
      "Zmiana imienia lub nazwiska pracownika z kontem aktualizuje również nazwę konta logowania; zmiana albo " +
      "wyczyszczenie `workEmail` dla pracownika z kontem oraz edycja pracownika w statusie `ANONYMIZED` zwracają " +
      "`409 CONFLICT`. Wymaga uprawnienia `core.employees.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [EMPLOYEE_ID_PARAM],
    requestBodySchemaName: "UpdateEmployee",
    requestBodySchema: UpdateEmployee,
    requestBodyDescription: "Pola pracownika do aktualizacji.",
    dataSchemaName: "Employee",
    dataSchema: Employee,
    responseSchemaName: "EmployeeResponse",
    responseDescription: "Zaktualizowany pracownik.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED", "EMAIL_DOMAIN_NOT_ALLOWED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  deactivateEmployee: {
    method: "POST",
    path: `${API_PREFIX}/employees/{employeeId}/deactivate`,
    operationId: "deactivateEmployee",
    tag: "People",
    summary: "Wyłącz konto pracownika",
    description:
      "Blokuje logowanie konta pracownika (`Account.status = DEACTIVATED`), usuwa wszystkie jego sesje logowania " +
      "oraz tokeny dostępu i odświeżania OAuth (także obrócone w 20-sekundowym oknie powtórki), cofa ewentualne " +
      "oczekujące zaproszenia tego konta, podbija `authzRevision`, emituje zdarzenie `organization.permissions.changed` " +
      "i zapisuje wpis audytu `account.deactivated`. Status zatrudnienia pracownika (`Employee.status`), przypisania " +
      "ról, członkostwa w jednostkach i dostępy do aplikacji (`AppAccess`) pozostają zachowane. Operacja jest " +
      "idempotentna w skutkach: ponowne wywołanie dla już wyłączonego konta zwraca bieżący stan bez kolejnego " +
      "zdarzenia ani podbicia `authzRevision`. Wymaga uprawnienia `core.employees.manage` w zakresie całej firmy " +
      "albo roli Ownera; odrzuca (`409 CONFLICT`) konto Ownera, własne konto wywołującego, pracownika bez konta, " +
      "konto `INVITED` oraz pracownika `ANONYMIZED`.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [EMPLOYEE_ID_PARAM],
    dataSchemaName: "Employee",
    dataSchema: Employee,
    responseSchemaName: "EmployeeResponse",
    responseDescription: "Pracownik z wyłączonym kontem logowania.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  reactivateEmployee: {
    method: "POST",
    path: `${API_PREFIX}/employees/{employeeId}/reactivate`,
    operationId: "reactivateEmployee",
    tag: "People",
    summary: "Przywróć konto pracownika",
    description:
      "Włącza ponownie wyłączone konto pracownika (`Account.status = ACTIVE`, czyści `deactivatedAt`), podbija " +
      "`authzRevision`, emituje zdarzenie `organization.permissions.changed` i zapisuje wpis audytu " +
      "`account.reactivated`. Zachowane przypisania ról i dostępy do aplikacji (`AppAccess`) od razu wracają do " +
      "działania. Operacja jest idempotentna w skutkach: ponowne wywołanie dla już aktywnego konta zwraca bieżący " +
      "stan bez kolejnego zdarzenia ani podbicia `authzRevision`. Wymaga uprawnienia `core.employees.manage` w " +
      "zakresie całej firmy albo roli Ownera; odrzuca (`409 CONFLICT`) konto Ownera, własne konto wywołującego, " +
      "pracownika bez konta, konto `INVITED` oraz pracownika `ANONYMIZED`.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [EMPLOYEE_ID_PARAM],
    dataSchemaName: "Employee",
    dataSchema: Employee,
    responseSchemaName: "EmployeeResponse",
    responseDescription: "Pracownik z przywróconym kontem logowania.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  resetEmployeeMfa: {
    method: "POST",
    path: `${API_PREFIX}/employees/{employeeId}/mfa/reset`,
    operationId: "resetEmployeeMfa",
    tag: "People",
    summary: "Zresetuj MFA pracownika",
    description:
      "Reset drugiego składnika logowania, np. gdy osoba zgubiła telefon i kody zapasowe (ADR-0117). Usuwa " +
      "aplikację z kodami, kody zapasowe, klucze dostępu i zaufane urządzenia konta, wyłącza drugi krok " +
      "logowania, usuwa wszystkie sesje logowania oraz tokeny dostępu i odświeżania OAuth, zapisuje wpis " +
      "`account.mfa.reset` w dzienniku firmy i wysyła osobie wiadomość z kategorii `security`. Przy następnym " +
      "logowaniu osoba ustawia MFA od nowa, jeśli jest wymagane. Wymaga roli Ownera albo uprawnienia " +
      "`core.employees.manage` w zakresie tego pracownika (jego jednostki albo cała firma). Odrzuca " +
      "(`409 CONFLICT`) własne konto wywołującego, konto Ownera (jego MFA resetuje zespół Monorise, ADR-0119), " +
      "pracownika bez konta, konto `INVITED` oraz pracownika `ANONYMIZED`.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [EMPLOYEE_ID_PARAM],
    dataSchemaName: "Employee",
    dataSchema: Employee,
    responseSchemaName: "EmployeeResponse",
    responseDescription: "Pracownik z wyłączonym MFA (`mfa.enabled = false`).",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  anonymizeEmployee: {
    method: "POST",
    path: `${API_PREFIX}/employees/{employeeId}/anonymize`,
    operationId: "anonymizeEmployee",
    tag: "People",
    summary: "Usuń dane osoby",
    description:
      "Nieodwracalnie usuwa dane osoby, która już nie pracuje (ADR-0120). Core zastępuje imię i nazwisko wpisem " +
      "„Usunięta osoba #1” (numer rośnie w firmie), czyści e-mail, stanowisko, wymiar pracy, zaproszenia i treść " +
      "powiadomień, usuwa hasło, MFA, sesje, role, dostęp do aplikacji i przynależność do jednostek, ustawia status " +
      "`ANONYMIZED` i wysyła `organization.employee.anonymized` z `requestId` i `accountId`. Identyfikatory pracownika i konta " +
      "zostają, żeby historia dalej się zgadzała. Każdy produkt, z którego firma korzysta albo korzystała w ostatnich " +
      "90 dniach, robi u siebie to samo i potwierdza zlecenie. Wymaga roli Ownera albo `core.employees.manage` " +
      "w zakresie całej firmy oraz wpisania imienia i nazwiska (`422`, gdy się nie zgadza). Odrzuca (`409 CONFLICT`) " +
      "Ownera, osobę z aktywnym kontem, osobę już usuniętą i osobę, która nadal pracuje według HiraHR (gdy firma z niego korzysta).",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    parameters: [EMPLOYEE_ID_PARAM],
    requestBodySchemaName: "AnonymizeEmployee",
    requestBodySchema: AnonymizeEmployee,
    requestBodyDescription: "Imię i nazwisko osoby jako potwierdzenie.",
    dataSchemaName: "DataRequest",
    dataSchema: DataRequest,
    responseSchemaName: "DataRequestResponse",
    responseDescription: "Zlecenie usunięcia danych ze stanem każdego produktu.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listDataRequests: {
    method: "GET",
    path: `${API_PREFIX}/data-requests`,
    operationId: "listDataRequests",
    tag: "People",
    summary: "Zlecenia usunięcia danych",
    description:
      "Zwraca stronicowaną listę zleceń usunięcia danych osób od najnowszych, ze stanem każdego produktu (ADR-0120). " +
      "`retention` mówi, które dane produkt zostawił z mocy prawa i do kiedy. Wymaga roli Ownera albo " +
      "`core.employees.manage` w zakresie całej firmy.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      ...PAGE_PARAMETERS,
      {
        name: "employeeId",
        in: "query",
        required: false,
        description: "Tylko zlecenia dotyczące tego pracownika.",
        schema: UuidParam,
      },
    ],
    dataSchemaName: "DataRequestList",
    dataSchema: DataRequestList,
    responseSchemaName: "DataRequestListResponse",
    responseDescription: "Strona zleceń usunięcia danych.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  completeProductDataRequest: {
    method: "PUT",
    path: `${API_PREFIX}/organizations/{organizationId}/data-requests/{requestId}/products/{productKey}`,
    operationId: "completeProductDataRequest",
    tag: "People",
    summary: "Potwierdzenie zlecenia danych z produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:data_requests.write`, ADR-0120). Produkt potwierdza, że usunął u siebie dane osoby ze zdarzenia " +
      "`organization.employee.anonymized` albo dane całej firmy ze zlecenia `claimProductDataDeletion` (wtedy " +
      "`retention` musi być `null`). `retention` podaje powód i ostatni dzień przechowywania danych, które firma " +
      "musi trzymać z mocy prawa, albo `null`. Potwierdzenie można powtórzyć; po usunięciu zatrzymanych danych produkt " +
      "wysyła je jeszcze raz z `null`. Klient musi należeć do produktu `productKey` (`403`), a produkt musi mieć " +
      "część w tym zleceniu (`404`).",
    auth: { scheme: "productOAuth", scopes: [DATA_REQUESTS_WRITE_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM, DATA_REQUEST_ID_PARAM, PRODUCT_KEY_PARAM],
    requestBodySchemaName: "CompleteDataRequest",
    requestBodySchema: CompleteDataRequest,
    requestBodyDescription: "Dane zatrzymane z mocy prawa albo `null`.",
    dataSchemaName: "DataRequest",
    dataSchema: DataRequest,
    responseSchemaName: "DataRequestResponse",
    responseDescription: "Zlecenie po potwierdzeniu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  claimProductDataDeletion: {
    method: "POST",
    path: `${API_PREFIX}/products/{productKey}/data-deletions/claim`,
    operationId: "claimProductDataDeletion",
    tag: "Organization",
    summary: "Pobierz zlecenie usunięcia danych firmy",
    description:
      "Endpoint maszynowy dla serwerów produktów (zakres `core:data_requests.write`, ADR-0120). " +
      "Po końcu umowy i czasie na pobranie danych atomowo rezerwuje dla produktu `productKey` na 30 minut najstarsze " +
      "niepotwierdzone zlecenie usunięcia firmy. Produkt usuwa wszystkie dane i pliki tej firmy, a potem potwierdza " +
      "je przez `completeProductDataRequest` z `retention: null`. Gdy nie ma pracy, zwraca `data: null`. " +
      "Operacja nie używa `Idempotency-Key`, ponieważ za każdym razem rezerwuje kolejne wolne zlecenie.",
    auth: { scheme: "productOAuth", scopes: [DATA_REQUESTS_WRITE_SCOPE] },
    idempotencyKey: false,
    successStatus: 200,
    envelope: true,
    parameters: [PRODUCT_KEY_PARAM],
    dataSchemaName: "ClaimDataDeletionResult",
    dataSchema: ClaimDataDeletionResult,
    responseSchemaName: "ClaimDataDeletionResponse",
    responseDescription: "Zarezerwowane zlecenie usunięcia albo `null`.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createSupportAccessGrant: {
    method: "POST",
    path: `${API_PREFIX}/support-access`,
    operationId: "createSupportAccessGrant",
    tag: "Organization",
    summary: "Udziel zespołowi Monorise dostępu serwisowego",
    description:
      "Daje zespołowi Monorise czasowy wgląd w wybrane aplikacje firmy, tylko do odczytu (ADR-0119). Dostępne " +
      "wyłącznie dla Ownera firmy (`403` dla pozostałych, także z `core.organization.manage`). Dostęp trwa od " +
      "1 do 168 godzin (domyślnie 48) i dotyczy tylko aplikacji, do których firma ma teraz dostęp. Zapisuje wpis " +
      "`support_access.granted` w dzienniku i wysyła Ownerowi e-mail. Powodu nie ma w dzienniku ani w e-mailu.",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateSupportAccessGrant",
    requestBodySchema: CreateSupportAccessGrant,
    requestBodyDescription: "Klucze aplikacji, czas dostępu w pełnych godzinach i opcjonalny powód.",
    dataSchemaName: "SupportAccessGrant",
    dataSchema: SupportAccessGrant,
    responseSchemaName: "SupportAccessGrantResponse",
    responseDescription: "Udzielona zgoda na dostęp serwisowy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listSupportAccessGrants: {
    method: "GET",
    path: `${API_PREFIX}/support-access`,
    operationId: "listSupportAccessGrants",
    tag: "Organization",
    summary: "Zgody na dostęp serwisowy",
    description:
      "Zwraca stronicowaną listę zgód na dostęp serwisowy zespołu Monorise od najnowszych, także odwołanych " +
      "i wygasłych (ADR-0119). Dostępne wyłącznie dla Ownera firmy. Wpisy jednej zgody zwraca `GET /audit-log` " +
      "z filtrem `supportAccessGrantId`.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [...PAGE_PARAMETERS],
    dataSchemaName: "SupportAccessGrantList",
    dataSchema: SupportAccessGrantList,
    responseSchemaName: "SupportAccessGrantListResponse",
    responseDescription: "Strona zgód na dostęp serwisowy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  revokeSupportAccessGrant: {
    method: "DELETE",
    path: `${API_PREFIX}/support-access/{grantId}`,
    operationId: "revokeSupportAccessGrant",
    tag: "Organization",
    summary: "Odwołaj dostęp serwisowy",
    description:
      "Odwołuje działającą zgodę na dostęp serwisowy (ADR-0119). Zgoda zostaje na liście ze stanem `REVOKED`, " +
      "a w dzienniku powstaje wpis `support_access.revoked`. Dostępne wyłącznie dla Ownera firmy. Zgody odwołanej " +
      "albo wygasłej nie da się odwołać (`409 CONFLICT`).",
    auth: "bearer",
    successStatus: 204,
    envelope: false,
    parameters: [SUPPORT_ACCESS_GRANT_ID_PARAM],
    responseDescription: "Dostęp serwisowy został odwołany.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createDataExport: {
    method: "POST",
    path: `${API_PREFIX}/data-exports`,
    operationId: "createDataExport",
    tag: "Organization",
    summary: "Zleć eksport danych firmy",
    description:
      "Zleca eksport wszystkich danych firmy (ADR-0120). Dostępne wyłącznie dla Ownera firmy (`403` dla pozostałych, " +
      "także z `core.organization.manage`). Firma może zlecić kolejny eksport po 24 godzinach (`409 CONFLICT` z datą " +
      "w strefie `Europe/Warsaw`). Zakłada część samego Core oraz po jednej części dla każdego produktu firmy " +
      "(dostęp aktywny albo zakończony w ostatnich 90 dniach) i publikuje `organization.data_export.requested`.",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    dataSchemaName: "DataExport",
    dataSchema: DataExport,
    responseSchemaName: "DataExportResponse",
    responseDescription: "Utworzony eksport danych firmy ze stanem części.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      409: ["CONFLICT"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listDataExports: {
    method: "GET",
    path: `${API_PREFIX}/data-exports`,
    operationId: "listDataExports",
    tag: "Organization",
    summary: "Lista eksportów danych firmy",
    description:
      "Zwraca stronicowaną listę eksportów danych firmy od najnowszych (ADR-0120). Dostępne wyłącznie dla Ownera firmy. " +
      "Lista plików zawiera tylko pliki bieżącej próby ukończonych części.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [...PAGE_PARAMETERS],
    dataSchemaName: "DataExportList",
    dataSchema: DataExportList,
    responseSchemaName: "DataExportListResponse",
    responseDescription: "Strona eksportów danych firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createDataExportDownload: {
    method: "POST",
    path: `${API_PREFIX}/data-exports/{exportId}/files/{fileId}/download`,
    operationId: "createDataExportDownload",
    tag: "Organization",
    summary: "Wystaw adres pobrania pliku eksportu",
    description:
      "Zwraca krótkotrwały adres pobrania (5 minut, załącznik) dla pliku z bieżącej próby ukończonej części eksportu " +
      "w statusie `PARTIAL` albo `READY` przed `expiresAt` (ADR-0120). Dostępne wyłącznie dla Ownera firmy. " +
      "Operacja nie używa `Idempotency-Key`, żeby wygasający link nie trafił do pamięci powtórzeń.",
    auth: "bearer",
    idempotencyKey: false,
    successStatus: 200,
    envelope: true,
    parameters: [DATA_EXPORT_ID_PARAM, DATA_EXPORT_FILE_ID_PARAM],
    dataSchemaName: "DataExportDownload",
    dataSchema: DataExportDownload,
    responseSchemaName: "DataExportDownloadResponse",
    responseDescription: "Krótkotrwały adres pobrania pliku ZIP.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  claimProductDataExport: {
    method: "POST",
    path: `${API_PREFIX}/products/{productKey}/data-exports/claim`,
    operationId: "claimProductDataExport",
    tag: "Organization",
    summary: "Pobierz część eksportu firmy do przygotowania",
    description:
      "Endpoint maszynowy dla serwerów produktów (zakres `core:data_requests.write`, ADR-0120). " +
      "Atomowo rezerwuje na 30 minut najstarszą otwartą część eksportu dla produktu `productKey` " +
      "i zwiększa numer próby (`attempt`). Gdy nie ma pracy, zwraca `data: null`. " +
      "Operacja nie używa `Idempotency-Key`, ponieważ za każdym razem rezerwuje kolejną wolną część.",
    auth: { scheme: "productOAuth", scopes: [DATA_REQUESTS_WRITE_SCOPE] },
    idempotencyKey: false,
    successStatus: 200,
    envelope: true,
    parameters: [PRODUCT_KEY_PARAM],
    dataSchemaName: "ClaimDataExportResult",
    dataSchema: ClaimDataExportResult,
    responseSchemaName: "ClaimDataExportResponse",
    responseDescription: "Zarezerwowana część eksportu albo `null`.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createProductDataExportFile: {
    method: "POST",
    path: `${API_PREFIX}/organizations/{organizationId}/data-exports/{exportId}/products/{productKey}/files`,
    operationId: "createProductDataExportFile",
    tag: "Organization",
    summary: "Zarejestruj plik archiwum eksportu z produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (zakres `core:data_requests.write`, ADR-0120). " +
      "Numeruje plik w ramach bieżącej próby (maks. 200 plików), przedłuża dzierżawę o 30 minut i zwraca " +
      "jednorazowy adres wysyłki ważny 1 godzinę wraz z dokładnymi nagłówkami (`uploadHeaders`). " +
      "Operacja nie używa `Idempotency-Key`, żeby nie zwracać wygasłego adresu wysyłki.",
    auth: { scheme: "productOAuth", scopes: [DATA_REQUESTS_WRITE_SCOPE] },
    idempotencyKey: false,
    successStatus: 201,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM, DATA_EXPORT_ID_PARAM, PRODUCT_KEY_PARAM],
    requestBodySchemaName: "CreateDataExportFile",
    requestBodySchema: CreateDataExportFile,
    requestBodyDescription: "Numer próby i dokładny rozmiar pliku ZIP w bajtach (1 do 5 GiB).",
    dataSchemaName: "DataExportFileUpload",
    dataSchema: DataExportFileUpload,
    responseSchemaName: "DataExportFileUploadResponse",
    responseDescription: "Identyfikator pliku oraz jednorazowy adres i nagłówki do wysyłki.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  completeProductDataExport: {
    method: "PUT",
    path: `${API_PREFIX}/organizations/{organizationId}/data-exports/{exportId}/products/{productKey}`,
    operationId: "completeProductDataExport",
    tag: "Organization",
    summary: "Potwierdź gotowość części eksportu z produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (zakres `core:data_requests.write`, ADR-0120). " +
      "Sprawdza w magazynie obecność i dokładny rozmiar wszystkich plików bieżącej próby (`409`, gdy brakuje pliku " +
      "albo rozmiar się różni). Powtórzenie potwierdzenia tej samej próby zwraca ten sam wynik. Gdy to ostatnia część, " +
      "eksport przechodzi w `READY` i Owner otrzymuje e-mail.",
    auth: { scheme: "productOAuth", scopes: [DATA_REQUESTS_WRITE_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM, DATA_EXPORT_ID_PARAM, PRODUCT_KEY_PARAM],
    requestBodySchemaName: "CompleteDataExportPart",
    requestBodySchema: CompleteDataExportPart,
    requestBodyDescription: "Numer bieżącej próby przygotowania części.",
    dataSchemaName: "CompletedDataExportPart",
    dataSchema: CompletedDataExportPart,
    responseSchemaName: "CompletedDataExportPartResponse",
    responseDescription: "Data ukończenia części eksportu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listInvitations: {
    method: "GET",
    path: `${API_PREFIX}/invitations`,
    operationId: "listInvitations",
    tag: "Invitations",
    summary: "Lista zaproszeń pracowników firmy",
    description:
      "Zwraca stronicowaną listę zaproszeń pracowników firmy (wygasłe wiersze `PENDING` są raportowane jako `EXPIRED`) " +
      "wraz ze stanem wysyłki e-maila (`delivery` z najnowszego zadania w kolejce `mail_outbox`, bez wewnętrznych błędów SMTP), " +
      "opcjonalnie filtrowaną statusem. Wymaga uprawnienia `core.employees.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      ...PAGE_PARAMETERS,
      {
        name: "status",
        in: "query",
        required: false,
        description: "Opcjonalny filtr statusu zaproszenia (`PENDING`, `ACCEPTED`, `EXPIRED` albo `REVOKED`).",
        schema: InvitationStatus,
      },
    ],
    dataSchemaName: "InvitationList",
    dataSchema: InvitationList,
    responseSchemaName: "InvitationListResponse",
    responseDescription: "Strona listy zaproszeń pracowników firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createInvitation: {
    method: "POST",
    path: `${API_PREFIX}/invitations`,
    operationId: "createInvitation",
    tag: "Invitations",
    summary: "Zaproś pracownika e-mailem",
    description:
      "Tworzy konto `INVITED` (dla nowego pracownika albo wskazanego `employeeId` bez konta), zaproszenie ważne 7 dni " +
      "oraz zadanie wysyłki wiadomości e-mail w transakcyjnej kolejce `mail_outbox` (`delivery.status = PENDING`, ADR-0021). " +
      "Wiadomość jest wysyłana po zatwierdzeniu transakcji przez worker z automatycznymi ponowieniami, więc błąd SMTP " +
      "nie wycofuje zaproszenia; jednorazowy token powstaje dopiero w chwili wysyłki. Adres musi należeć do zweryfikowanej " +
      "domeny firmy. Wymaga uprawnienia `core.employees.manage` w zakresie całej firmy albo roli Ownera. " +
      "Opcjonalnie w tej samej transakcji (ADR-0118): członkostwo w jednostkach (`unitIds`, wymaga " +
      "`core.structure.manage` dla jednostki), wymiar pracy (`workSchedule`), dostęp do aplikacji (`apps`, wymaga " +
      "`core.app_access.manage`) i role (`roleAssignments`, wymaga `core.roles.assign` i reguły delegowania). " +
      "Błąd w którejś sekcji wycofuje całe zaproszenie, a `details[].field` wskazuje sekcję (np. `403` z polem `apps`).",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateInvitation",
    requestBodySchema: CreateInvitation,
    requestBodyDescription:
      "Adres e-mail oraz imię i nazwisko albo identyfikator istniejącego pracownika bez konta; opcjonalnie dział, " +
      "wymiar pracy, aplikacje i role.",
    dataSchemaName: "Invitation",
    dataSchema: Invitation,
    responseSchemaName: "InvitationResponse",
    responseDescription: "Utworzone zaproszenie ze stanem kolejki wysyłki (bez tokenu aktywacyjnego).",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  resendInvitation: {
    method: "POST",
    path: `${API_PREFIX}/invitations/{invitationId}/resend`,
    operationId: "resendInvitation",
    tag: "Invitations",
    summary: "Wyślij ponownie zaproszenie pracownika",
    description:
      "Natychmiast unieważnia poprzedni link aktywacyjny dla zaproszenia `PENDING`, `EXPIRED` albo `REVOKED`, ustawia " +
      "nowy 7-dniowy termin ważności i status `PENDING`, anuluje poprzednie oczekujące zadania w kolejce `mail_outbox` " +
      "oraz kolejkuje nową wysyłkę wiadomości e-mail (`delivery.status = PENDING`). Wymaga uprawnienia " +
      "`core.employees.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [INVITATION_ID_PARAM],
    dataSchemaName: "Invitation",
    dataSchema: Invitation,
    responseSchemaName: "InvitationResponse",
    responseDescription:
      "Zaktualizowane zaproszenie z nowym terminem ważności i stanem kolejki (bez tokenu aktywacyjnego).",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  revokeInvitation: {
    method: "DELETE",
    path: `${API_PREFIX}/invitations/{invitationId}`,
    operationId: "revokeInvitation",
    tag: "Invitations",
    summary: "Cofnij oczekujące zaproszenie",
    description:
      "Zmienia status oczekującego zaproszenia z `PENDING` na `REVOKED` i anuluje jego oczekujące zadania wysyłki " +
      "w kolejce `mail_outbox` (`CANCELLED`). Konto pozostaje w statusie `INVITED`, a zaproszenie można później " +
      "wysłać ponownie. Wymaga uprawnienia `core.employees.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 204,
    envelope: false,
    parameters: [INVITATION_ID_PARAM],
    responseDescription: "Zaproszenie zostało cofnięte.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listUnits: {
    method: "GET",
    path: `${API_PREFIX}/units`,
    operationId: "listUnits",
    tag: "Structure",
    summary: "Lista jednostek organizacyjnych firmy",
    description:
      "Zwraca stronicowaną, płaską listę jednostek organizacyjnych z polem `parentId`, opcjonalnie filtrowaną statusem.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      ...PAGE_PARAMETERS,
      {
        name: "status",
        in: "query",
        required: false,
        description: "Opcjonalny filtr statusu jednostki (`ACTIVE` albo `ARCHIVED`).",
        schema: UnitStatus,
      },
    ],
    dataSchemaName: "UnitList",
    dataSchema: UnitList,
    responseSchemaName: "UnitListResponse",
    responseDescription: "Strona listy jednostek organizacyjnych firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createUnit: {
    method: "POST",
    path: `${API_PREFIX}/units`,
    operationId: "createUnit",
    tag: "Structure",
    summary: "Utwórz jednostkę organizacyjną",
    description:
      "Dodaje oddział, dział lub zespół do drzewa struktury firmy (ADR-0032). Wymaga uprawnienia " +
      "`core.structure.manage` na jednostce nadrzędnej (albo w zakresie całej firmy dla jednostki głównej) lub roli Ownera.",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateUnit",
    requestBodySchema: CreateUnit,
    requestBodyDescription: "Dane nowej jednostki organizacyjnej.",
    dataSchemaName: "Unit",
    dataSchema: Unit,
    responseSchemaName: "UnitResponse",
    responseDescription: "Utworzona jednostka organizacyjna.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  updateUnit: {
    method: "PATCH",
    path: `${API_PREFIX}/units/{unitId}`,
    operationId: "updateUnit",
    tag: "Structure",
    summary: "Zmień jednostkę organizacyjną",
    description:
      "Zmienia nazwę, przenosi jednostkę w drzewie (z kontrolą cykli) albo zmienia jej status " +
      "(archiwizacja tylko bez aktywnych jednostek podrzędnych). Wymaga uprawnienia `core.structure.manage` " +
      "na jednostce oraz — przy przenoszeniu — również na nowej jednostce nadrzędnej (lub całej firmie).",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [UNIT_ID_PARAM],
    requestBodySchemaName: "UpdateUnit",
    requestBodySchema: UpdateUnit,
    requestBodyDescription: "Pola jednostki organizacyjnej do aktualizacji.",
    dataSchemaName: "Unit",
    dataSchema: Unit,
    responseSchemaName: "UnitResponse",
    responseDescription: "Zaktualizowana jednostka organizacyjna.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listUnitMembers: {
    method: "GET",
    path: `${API_PREFIX}/units/{unitId}/members`,
    operationId: "listUnitMembers",
    tag: "Structure",
    summary: "Lista członków jednostki organizacyjnej",
    description:
      "Zwraca stronicowaną listę pracowników przypisanych do wskazanej jednostki organizacyjnej wraz z ich rolą.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [UNIT_ID_PARAM, ...PAGE_PARAMETERS],
    dataSchemaName: "UnitMemberList",
    dataSchema: UnitMemberList,
    responseSchemaName: "UnitMemberListResponse",
    responseDescription: "Strona listy członków jednostki organizacyjnej.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  putUnitMember: {
    method: "PUT",
    path: `${API_PREFIX}/units/{unitId}/members/{employeeId}`,
    operationId: "putUnitMember",
    tag: "Structure",
    summary: "Przypisz pracownika do jednostki lub zmień jego rolę",
    description:
      "Operacja idempotentna: przypisuje pracownika do jednostki albo aktualizuje jego rolę (`MEMBER`/`LEADER`). " +
      "Wymaga uprawnienia `core.structure.manage` na wskazanej jednostce albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [UNIT_ID_PARAM, EMPLOYEE_ID_PARAM],
    requestBodySchemaName: "PutUnitMember",
    requestBodySchema: PutUnitMember,
    requestBodyDescription: "Rola pracownika w jednostce.",
    dataSchemaName: "UnitMember",
    dataSchema: UnitMember,
    responseSchemaName: "UnitMemberResponse",
    responseDescription: "Zapisane członkostwo pracownika w jednostce.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  deleteUnitMember: {
    method: "DELETE",
    path: `${API_PREFIX}/units/{unitId}/members/{employeeId}`,
    operationId: "deleteUnitMember",
    tag: "Structure",
    summary: "Usuń pracownika z jednostki organizacyjnej",
    description:
      "Usuwa przypisanie pracownika do wskazanej jednostki. Wymaga uprawnienia `core.structure.manage` " +
      "na tej jednostce albo roli Ownera.",
    auth: "bearer",
    successStatus: 204,
    envelope: false,
    parameters: [UNIT_ID_PARAM, EMPLOYEE_ID_PARAM],
    responseDescription: "Członkostwo pracownika w jednostce zostało usunięte.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listPermissions: {
    method: "GET",
    path: `${API_PREFIX}/permissions`,
    operationId: "listPermissions",
    tag: "Permissions",
    summary: "Lista zarejestrowanych uprawnień",
    description:
      "Zwraca stronicowaną listę uprawnień platformy i produktów. Domyślnie pomija wycofane uprawnienia; " +
      "dostępna dla każdego aktywnego konta firmy.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      ...PAGE_PARAMETERS,
      {
        name: "product",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po kluczu produktu (np. `timotime`) albo `core` dla uprawnień platformy.",
        schema: ProductKey,
      },
      {
        name: "includeDeprecated",
        in: "query",
        required: false,
        description: "Czy uwzględnić wycofane uprawnienia (domyślnie `false`).",
        schema: IncludeDeprecatedParam,
      },
    ],
    dataSchemaName: "PermissionList",
    dataSchema: PermissionList,
    responseSchemaName: "PermissionListResponse",
    responseDescription: "Strona listy zarejestrowanych uprawnień.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  registerProductPermissions: {
    method: "PUT",
    path: `${API_PREFIX}/products/{productKey}/permissions`,
    operationId: "registerProductPermissions",
    tag: "Permissions",
    summary: "Zarejestruj manifest uprawnień produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:permissions.register`). Idempotentnie dodaje i aktualizuje uprawnienia produktu oraz oznacza " +
      "brakujące jako wycofane (bez usuwania).",
    auth: { scheme: "productOAuth", scopes: [PERMISSIONS_REGISTER_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [PRODUCT_KEY_PARAM],
    requestBodySchemaName: "RegisterPermissionsRequest",
    requestBodySchema: RegisterPermissionsRequest,
    requestBodyDescription: "Manifest uprawnień produktu (1–500 pozycji z prefiksem `<productKey>.`).",
    dataSchemaName: "RegisterPermissionsResult",
    dataSchema: RegisterPermissionsResult,
    responseSchemaName: "RegisterPermissionsResponse",
    responseDescription: "Podsumowanie zmian w rejestrze uprawnień produktu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  registerProductRoleTemplates: {
    method: "PUT",
    path: `${API_PREFIX}/products/{productKey}/role-templates`,
    operationId: "registerProductRoleTemplates",
    tag: "Roles",
    summary: "Zarejestruj gotowe role (szablony) produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:permissions.register`). Idempotentnie dodaje i aktualizuje szablony ról produktu, archiwizuje " +
      "brakujące i przywraca ponownie obecne.",
    auth: { scheme: "productOAuth", scopes: [PERMISSIONS_REGISTER_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [PRODUCT_KEY_PARAM],
    requestBodySchemaName: "RegisterRoleTemplatesRequest",
    requestBodySchema: RegisterRoleTemplatesRequest,
    requestBodyDescription: "Manifest gotowych ról produktu (klucze z prefiksem `<productKey>.`).",
    dataSchemaName: "RegisterRoleTemplatesResult",
    dataSchema: RegisterRoleTemplatesResult,
    responseSchemaName: "RegisterRoleTemplatesResponse",
    responseDescription: "Podsumowanie zmian w gotowych rolach produktu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listRoles: {
    method: "GET",
    path: `${API_PREFIX}/roles`,
    operationId: "listRoles",
    tag: "Roles",
    summary: "Lista ról firmy i gotowych szablonów",
    description:
      "Zwraca stronicowaną listę ról firmy wraz z gotowymi szablonami (domyślnie bez ról zarchiwizowanych). " +
      "Dostępna dla każdego aktywnego konta firmy.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      ...PAGE_PARAMETERS,
      {
        name: "product",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po kluczu produktu (np. `timotime`) albo `core` dla ról platformowych.",
        schema: ProductKey,
      },
      {
        name: "includeTemplates",
        in: "query",
        required: false,
        description: "Czy uwzględnić gotowe role (szablony) — domyślnie `true`.",
        schema: IncludeTemplatesParam,
      },
      {
        name: "includeArchived",
        in: "query",
        required: false,
        description: "Czy uwzględnić zarchiwizowane role — domyślnie `false`.",
        schema: IncludeArchivedParam,
      },
    ],
    dataSchemaName: "RoleList",
    dataSchema: RoleList,
    responseSchemaName: "RoleListResponse",
    responseDescription: "Strona listy ról.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getRole: {
    method: "GET",
    path: `${API_PREFIX}/roles/{roleId}`,
    operationId: "getRole",
    tag: "Roles",
    summary: "Pobierz szczegóły roli wraz z kluczami uprawnień",
    description: "Zwraca rolę firmy albo gotowy szablon roli wraz z listą jej kluczy uprawnień.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [ROLE_ID_PARAM],
    dataSchemaName: "Role",
    dataSchema: Role,
    responseSchemaName: "RoleResponse",
    responseDescription: "Szczegóły roli.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createRole: {
    method: "POST",
    path: `${API_PREFIX}/roles`,
    operationId: "createRole",
    tag: "Roles",
    summary: "Utwórz rolę firmy lub skopiuj istniejącą rolę",
    description:
      "Tworzy własną rolę firmy od zera albo kopiuje gotowy szablon lub istniejącą rolę firmy (`copyFromRoleId`). " +
      "Wymaga uprawnienia `core.roles.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateRole",
    requestBodySchema: CreateRole,
    requestBodyDescription: "Dane nowej roli firmy albo identyfikator kopiowanej roli.",
    dataSchemaName: "Role",
    dataSchema: Role,
    responseSchemaName: "RoleResponse",
    responseDescription: "Utworzona rola firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  updateRole: {
    method: "PATCH",
    path: `${API_PREFIX}/roles/{roleId}`,
    operationId: "updateRole",
    tag: "Roles",
    summary: "Zmień nazwę, opis lub uprawnienia roli firmy",
    description:
      "Aktualizuje aktywną rolę firmy (szablony zwracają `403`). Zmiana listy uprawnień podbija `authzRevision` " +
      "wszystkich kont z przypisaną tą rolą. Wymaga `core.roles.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [ROLE_ID_PARAM],
    requestBodySchemaName: "UpdateRole",
    requestBodySchema: UpdateRole,
    requestBodyDescription: "Pola roli firmy do aktualizacji.",
    dataSchemaName: "Role",
    dataSchema: Role,
    responseSchemaName: "RoleResponse",
    responseDescription: "Zaktualizowana rola firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  archiveRole: {
    method: "DELETE",
    path: `${API_PREFIX}/roles/{roleId}`,
    operationId: "archiveRole",
    tag: "Roles",
    summary: "Zarchiwizuj rolę firmy",
    description:
      "Archiwizuje rolę firmy (ustawia `archivedAt`). Zwraca `409 CONFLICT`, dopóki rola ma jakiekolwiek " +
      "przypisania, oraz `403` dla szablonów. Wymaga `core.roles.manage` w zakresie całej firmy albo roli Ownera.",
    auth: "bearer",
    successStatus: 204,
    envelope: false,
    parameters: [ROLE_ID_PARAM],
    responseDescription: "Rola firmy została zarchiwizowana.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listRoleAssignments: {
    method: "GET",
    path: `${API_PREFIX}/role-assignments`,
    operationId: "listRoleAssignments",
    tag: "Roles",
    summary: "Lista przypisań ról w firmie",
    description:
      "Owner oraz konta z uprawnieniem `core.roles.assign` lub `core.roles.manage` (w dowolnym zakresie) widzą " +
      "wszystkie przypisania firmy; pozostałe konta widzą wyłącznie własne przypisania.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      ...PAGE_PARAMETERS,
      {
        name: "accountId",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po identyfikatorze konta (UUID v7).",
        schema: UuidParam,
      },
      {
        name: "roleId",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po identyfikatorze roli (UUID v7).",
        schema: UuidParam,
      },
    ],
    dataSchemaName: "RoleAssignmentList",
    dataSchema: RoleAssignmentList,
    responseSchemaName: "RoleAssignmentListResponse",
    responseDescription: "Strona listy przypisań ról.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createRoleAssignment: {
    method: "POST",
    path: `${API_PREFIX}/role-assignments`,
    operationId: "createRoleAssignment",
    tag: "Roles",
    summary: "Nadaj rolę kontu w firmie z zakresem i opcjonalnym terminem",
    description:
      "Przypisuje aktywną rolę (firmową albo gotowy szablon) kontu w zakresie `ORGANIZATION`, `UNIT` lub `RESOURCE`. " +
      "Wymaga roli Ownera albo `core.roles.assign` obejmującego docelowy zakres oraz posiadania każdego uprawnienia " +
      "roli w tym zakresie (ADR-0035).",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateRoleAssignment",
    requestBodySchema: CreateRoleAssignment,
    requestBodyDescription: "Dane nowego przypisania roli.",
    dataSchemaName: "RoleAssignment",
    dataSchema: RoleAssignment,
    responseSchemaName: "RoleAssignmentResponse",
    responseDescription: "Utworzone przypisanie roli.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  deleteRoleAssignment: {
    method: "DELETE",
    path: `${API_PREFIX}/role-assignments/{assignmentId}`,
    operationId: "deleteRoleAssignment",
    tag: "Roles",
    summary: "Odbierz przypisanie roli",
    description:
      "Usuwa przypisanie roli i podbija `authzRevision` konta (historia trafia do dziennika zdarzeń). " +
      "Wymaga tych samych uprawnień co nadanie tego przypisania albo roli Ownera.",
    auth: "bearer",
    successStatus: 204,
    envelope: false,
    parameters: [ASSIGNMENT_ID_PARAM],
    responseDescription: "Przypisanie roli zostało odebrane.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listProductResourceRoles: {
    method: "GET",
    path: `${API_PREFIX}/organizations/{organizationId}/products/{productKey}/resource-roles`,
    operationId: "listProductResourceRoles",
    tag: "Roles",
    summary: "Lista przypisań gotowych ról produktu do zasobu",
    description:
      "Endpoint maszynowy dla serwera produktu (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:resource_roles.write`, ADR-0109). Zwraca do " +
      `${MAX_PRODUCT_RESOURCE_ROLES_PER_RESOURCE} przypisań gotowych ról wskazanego produktu w zakresie ` +
      "`RESOURCE` dla podanego `resourceId`, posortowanych według `createdAt`, a następnie `id` (`meta.nextCursor = null`). " +
      "Klient musi należeć do `productKey`, a firma musi mieć aktywny dostęp do produktu (`403`).",
    auth: { scheme: "productOAuth", scopes: [RESOURCE_ROLES_WRITE_SCOPE] },
    successStatus: 200,
    envelope: true,
    listEnvelope: true,
    parameters: [ORGANIZATION_ID_PARAM, PRODUCT_KEY_PARAM, RESOURCE_ID_QUERY_PARAM],
    dataSchemaName: "ProductResourceRoleList",
    dataSchema: ProductResourceRoleList,
    responseSchemaName: "ProductResourceRoleListResponse",
    responseDescription: "Lista przypisań gotowych ról produktu dla wskazanego zasobu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createProductResourceRole: {
    method: "POST",
    path: `${API_PREFIX}/organizations/{organizationId}/products/{productKey}/resource-roles`,
    operationId: "createProductResourceRole",
    tag: "Roles",
    summary: "Nadaj gotową rolę produktu w zakresie zasobu w imieniu użytkownika",
    description:
      "Endpoint maszynowy dla serwera produktu (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:resource_roles.write`, obsługuje nagłówek `Idempotency-Key`, ADR-0109). Nadaje aktywną gotową rolę " +
      "tego produktu w zakresie `RESOURCE` wskazanemu aktywnemu kontu z aktywnym `AppAccess` (brak dostępu do " +
      `aplikacji zwraca \`409 APP_ACCESS_REQUIRED\`), z limitem ${MAX_PRODUCT_RESOURCE_ROLES_PER_RESOURCE} przypisań na zasób. ` +
      "Podbija `authzRevision` docelowego konta i zapisuje wpis w dzienniku firmy (`role.assigned`, `actorType = PRODUCT`).",
    auth: { scheme: "productOAuth", scopes: [RESOURCE_ROLES_WRITE_SCOPE] },
    successStatus: 201,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM, PRODUCT_KEY_PARAM],
    requestBodySchemaName: "CreateProductResourceRole",
    requestBodySchema: CreateProductResourceRole,
    requestBodyDescription: "Dane nowego przypisania gotowej roli produktu w zakresie zasobu.",
    dataSchemaName: "ProductResourceRole",
    dataSchema: ProductResourceRole,
    responseSchemaName: "ProductResourceRoleResponse",
    responseDescription: "Utworzone przypisanie gotowej roli produktu w zakresie zasobu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT", "APP_ACCESS_REQUIRED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  deleteProductResourceRole: {
    method: "DELETE",
    path: `${API_PREFIX}/organizations/{organizationId}/products/{productKey}/resource-roles/{assignmentId}`,
    operationId: "deleteProductResourceRole",
    tag: "Roles",
    summary: "Odbierz pojedyncze przypisanie gotowej roli produktu na zasobie",
    description:
      "Endpoint maszynowy dla serwera produktu (zakres `core:resource_roles.write`, ADR-0109). Usuwa wskazane " +
      "przypisanie gotowej roli tego produktu w zakresie `RESOURCE` w imieniu aktywnego konta `actorAccountId`, " +
      "podbija `authzRevision` konta i zapisuje wpis w dzienniku firmy (`role.revoked`, `actorType = PRODUCT`).",
    auth: { scheme: "productOAuth", scopes: [RESOURCE_ROLES_WRITE_SCOPE] },
    successStatus: 204,
    envelope: false,
    parameters: [ORGANIZATION_ID_PARAM, PRODUCT_KEY_PARAM, ASSIGNMENT_ID_PARAM, ACTOR_ACCOUNT_ID_QUERY_PARAM],
    responseDescription: "Przypisanie roli produktu zostało odebrane.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  deleteProductResourceRoles: {
    method: "DELETE",
    path: `${API_PREFIX}/organizations/{organizationId}/products/{productKey}/resource-roles`,
    operationId: "deleteProductResourceRoles",
    tag: "Roles",
    summary: "Odbierz wszystkie przypisania gotowych ról produktu na zasobie",
    description:
      "Endpoint maszynowy dla serwera produktu (zakres `core:resource_roles.write`, ADR-0109). Usuwa wszystkie " +
      "przypisania gotowych ról tego produktu w zakresie `RESOURCE` dla wskazanego `resourceId` (zwraca `204` także " +
      "gdy nic nie pasowało), podbija `authzRevision` wszystkich dotkniętych kont oraz zapisuje po jednym wpisie " +
      "`role.revoked` (`actorType = PRODUCT`) na każde usunięte przypisanie.",
    auth: { scheme: "productOAuth", scopes: [RESOURCE_ROLES_WRITE_SCOPE] },
    successStatus: 204,
    envelope: false,
    parameters: [ORGANIZATION_ID_PARAM, PRODUCT_KEY_PARAM, RESOURCE_ID_QUERY_PARAM, ACTOR_ACCOUNT_ID_QUERY_PARAM],
    responseDescription: "Wszystkie pasujące przypisania ról produktu na zasobie zostały odebrane.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getProductPermissionSnapshot: {
    method: "GET",
    path: `${API_PREFIX}/products/{productKey}/permission-snapshot`,
    operationId: "getProductPermissionSnapshot",
    tag: "Permissions",
    summary: "Pobierz migawkę uprawnień konta dla produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:permissions.read`). Zwraca migawkę uprawnień zgodną ze schematem `permissionSnapshotSchema` " +
      "z `@monorise-team/permissions`: aktywność produktu dla firmy i konta, wyłącznie nadania uprawnień tego produktu " +
      "(nigdy `core.*`) oraz pełne drzewo jednostek firmy (łącznie z `ARCHIVED`). Dla `sub` z tokenu wsparcia " +
      "(ADR-0119) zwraca uprawnienia produktu oznaczone `support`, w zakresie całej firmy i do końca zgody.",
    auth: { scheme: "productOAuth", scopes: [PERMISSIONS_READ_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [
      PRODUCT_KEY_PARAM,
      {
        name: "organizationId",
        in: "query",
        required: true,
        description: "Identyfikator firmy (UUID v7), w której kontekście pobierana jest migawka.",
        schema: UuidParam,
      },
      {
        name: "accountId",
        in: "query",
        required: true,
        description: "Identyfikator konta pracownika (UUID v7) albo `sub` z tokenu wsparcia.",
        schema: UuidParam,
      },
    ],
    dataSchemaName: "PermissionSnapshot",
    dataSchema: PermissionSnapshot,
    responseSchemaName: "PermissionSnapshotResponse",
    responseDescription: "Migawka uprawnień konta dla wskazanego produktu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listProductEvents: {
    method: "GET",
    path: `${API_PREFIX}/products/{productKey}/events`,
    operationId: "listProductEvents",
    tag: "Events",
    summary: "Kanał zdarzeń Core dla serwera produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:events.read`). Zwraca wysłane zdarzenia Core (koperta `@monorise-team/events` z numerem " +
      "`sequence`) w rosnącej kolejności numerów, wyłącznie dla firm z aktywnym dostępem do produktu. Produkt " +
      "zapamiętuje numer ostatnio przetworzonego zdarzenia i pyta o kolejne (`cursor`). `meta.nextCursor` to " +
      "numer ostatniego zdarzenia, gdy strona jest pełna, a `null`, gdy produkt jest na bieżąco. Rozwiązanie " +
      "do czasu EventBridge i SQS (ADR-0045).",
    auth: { scheme: "productOAuth", scopes: [EVENTS_READ_SCOPE] },
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      PRODUCT_KEY_PARAM,
      {
        name: "cursor",
        in: "query",
        required: false,
        description:
          "Numer ostatnio przetworzonego zdarzenia (wyłącznie, jawny, nie nieprzezroczysty); brak albo `0` = od początku kanału.",
        schema: EventFeedPosition,
      },
      {
        name: "limit",
        in: "query",
        required: false,
        description: `Liczba zdarzeń na stronie (1–${MAX_EVENT_FEED_LIMIT}, domyślnie ${DEFAULT_EVENT_FEED_LIMIT}).`,
        schema: z.number().int().min(1).max(MAX_EVENT_FEED_LIMIT).default(DEFAULT_EVENT_FEED_LIMIT),
      },
    ],
    dataSchemaName: "ProductEventList",
    dataSchema: ProductEventList,
    responseSchemaName: "ProductEventListResponse",
    responseDescription: "Strona kanału zdarzeń produktu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listProductDirectoryUnits: {
    method: "GET",
    path: `${API_PREFIX}/products/{productKey}/directory/units`,
    operationId: "listProductDirectoryUnits",
    tag: "Directory",
    summary: "Lista jednostek firmy dla serwera produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:directory.read`). Zwraca płaską listę jednostek z polem `parentId`, opcjonalnie filtrowaną statusem, " +
      "np. dla nazw działów w trybie wsparcia, w którym Core API nie przyjmuje tokenu operatora (ADR-0119). " +
      "Wymaga zgodności klienta z `products.registrationClientId` oraz aktywnego dostępu firmy (`Entitlement`) do " +
      "wskazanego produktu. Działa w kontekście RLS wskazanej firmy.",
    auth: { scheme: "productOAuth", scopes: [DIRECTORY_READ_SCOPE] },
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      PRODUCT_KEY_PARAM,
      {
        name: "organizationId",
        in: "query",
        required: true,
        description: "Identyfikator firmy (UUID v7), dla której pobierane są jednostki.",
        schema: UuidParam,
      },
      {
        name: "status",
        in: "query",
        required: false,
        description: "Opcjonalny filtr statusu jednostki (`ACTIVE` albo `ARCHIVED`).",
        schema: UnitStatus,
      },
      ...PAGE_PARAMETERS,
    ],
    dataSchemaName: "DirectoryUnitList",
    dataSchema: DirectoryUnitList,
    responseSchemaName: "DirectoryUnitListResponse",
    responseDescription: "Strona listy jednostek firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listProductDirectoryUnitMembers: {
    method: "GET",
    path: `${API_PREFIX}/products/{productKey}/directory/unit-members`,
    operationId: "listProductDirectoryUnitMembers",
    tag: "Directory",
    summary: "Lista członkostw pracowników w jednostkach dla serwera produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:directory.read`). Zwraca członkostwa w jednostkach wraz z surowym harmonogramem pracy (`workSchedule`) " +
      "oraz efektywnym harmonogramem (`effectiveWorkSchedule`, uwzględniającym domyślny harmonogram firmy). " +
      "Wymaga zgodności klienta z `products.registrationClientId` oraz aktywnego dostępu firmy (`Entitlement`) do " +
      "wskazanego produktu. Działa w kontekście RLS wskazanej firmy.",
    auth: { scheme: "productOAuth", scopes: [DIRECTORY_READ_SCOPE] },
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      PRODUCT_KEY_PARAM,
      {
        name: "organizationId",
        in: "query",
        required: true,
        description: "Identyfikator firmy (UUID v7), dla której pobierane są członkostwa.",
        schema: UuidParam,
      },
      {
        name: "unitId",
        in: "query",
        required: false,
        description: `Opcjonalny powtarzalny filtr po identyfikatorach jednostek (maks. ${MAX_DIRECTORY_FILTER_IDS}; brak = wszystkie jednostki firmy).`,
        schema: RepeatableUuidParam,
      },
      ...PAGE_PARAMETERS,
    ],
    dataSchemaName: "DirectoryUnitMemberList",
    dataSchema: DirectoryUnitMemberList,
    responseSchemaName: "DirectoryUnitMemberListResponse",
    responseDescription: "Strona listy członkostw pracowników w jednostkach firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listProductDirectoryEmployees: {
    method: "GET",
    path: `${API_PREFIX}/products/{productKey}/directory/employees`,
    operationId: "listProductDirectoryEmployees",
    tag: "Directory",
    summary: "Lista podstawowych danych pracowników dla serwera produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:directory.read`). Zwraca wyłącznie minimalne pola identyfikacyjne, surowy harmonogram pracy (`workSchedule`) " +
      "oraz efektywny harmonogram (`effectiveWorkSchedule`, uwzględniający domyślny harmonogram firmy; bez służbowego " +
      "e-maila i stanowiska). Wymaga zgodności klienta produktu oraz aktywnego dostępu firmy (`Entitlement`).",
    auth: { scheme: "productOAuth", scopes: [DIRECTORY_READ_SCOPE] },
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      PRODUCT_KEY_PARAM,
      {
        name: "organizationId",
        in: "query",
        required: true,
        description: "Identyfikator firmy (UUID v7), dla której pobierani są pracownicy.",
        schema: UuidParam,
      },
      {
        name: "employeeId",
        in: "query",
        required: false,
        description: `Opcjonalny powtarzalny filtr po identyfikatorach pracowników (maks. ${MAX_DIRECTORY_FILTER_IDS}; brak = wszyscy pracownicy firmy).`,
        schema: RepeatableUuidParam,
      },
      ...PAGE_PARAMETERS,
    ],
    dataSchemaName: "DirectoryEmployeeList",
    dataSchema: DirectoryEmployeeList,
    responseSchemaName: "DirectoryEmployeeListResponse",
    responseDescription: "Strona listy podstawowych danych pracowników firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getProductDirectoryOrganization: {
    method: "GET",
    path: `${API_PREFIX}/products/{productKey}/directory/organization`,
    operationId: "getProductDirectoryOrganization",
    tag: "Directory",
    summary: "Podstawowe dane firmy (strefa czasowa i domyślny harmonogram) dla serwera produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:directory.read`). Zwraca minimalny profil firmy (`id`, `name`, `status`, `timeZone`, `defaultWorkSchedule`, " +
      "bez danych domenowych). Wymaga zgodności klienta produktu oraz aktywnego dostępu firmy (`Entitlement`). Działa pod RLS.",
    auth: { scheme: "productOAuth", scopes: [DIRECTORY_READ_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [
      PRODUCT_KEY_PARAM,
      {
        name: "organizationId",
        in: "query",
        required: true,
        description: "Identyfikator firmy (UUID v7), której profil jest pobierany.",
        schema: UuidParam,
      },
    ],
    dataSchemaName: "DirectoryOrganization",
    dataSchema: DirectoryOrganization,
    responseSchemaName: "DirectoryOrganizationResponse",
    responseDescription: "Podstawowe dane firmy wraz ze strefą czasową IANA.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getProductDirectoryCalendar: {
    method: "GET",
    path: `${API_PREFIX}/products/{productKey}/directory/calendar`,
    operationId: "getProductDirectoryCalendar",
    tag: "Directory",
    summary: "Roczny kalendarz dni wolnych firmy dla serwera produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:directory.read`, ADR-0107). Zwraca posortowaną listę polskich świąt ustawowych (`STATUTORY`) " +
      "oraz dni wolnych wyznaczonych przez firmę (`COMPANY_DAY_OFF`, z polem `id`) we wskazanym roku. " +
      "Wymaga zgodności klienta produktu oraz aktywnego dostępu firmy (`Entitlement`). Działa pod RLS.",
    auth: { scheme: "productOAuth", scopes: [DIRECTORY_READ_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [
      PRODUCT_KEY_PARAM,
      {
        name: "organizationId",
        in: "query",
        required: true,
        description: "Identyfikator firmy (UUID v7), której kalendarz jest pobierany.",
        schema: UuidParam,
      },
      CALENDAR_YEAR_PARAM,
    ],
    dataSchemaName: "DirectoryCalendar",
    dataSchema: DirectoryCalendar,
    responseSchemaName: "DirectoryCalendarResponse",
    responseDescription: "Roczny kalendarz dni wolnych firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listEntitlements: {
    method: "GET",
    path: `${API_PREFIX}/entitlements`,
    operationId: "listEntitlements",
    tag: "AppAccess",
    summary: "Lista dostępów firmy do produktów",
    description:
      "Zwraca stronicowaną, wyłącznie do odczytu listę dostępów firmy do produktów (Entitlements), " +
      "dostępną dla każdego aktywnego konta firmy.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      ...PAGE_PARAMETERS,
      {
        name: "status",
        in: "query",
        required: false,
        description: "Opcjonalny filtr statusu dostępu (`ACTIVE`, `SUSPENDED` albo `ENDED`).",
        schema: EntitlementStatus,
      },
    ],
    dataSchemaName: "EntitlementList",
    dataSchema: EntitlementList,
    responseSchemaName: "EntitlementListResponse",
    responseDescription: "Strona listy dostępów firmy do produktów.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listAppAccess: {
    method: "GET",
    path: `${API_PREFIX}/app-access`,
    operationId: "listAppAccess",
    tag: "AppAccess",
    summary: "Lista wpisów dostępu kont do aplikacji",
    description:
      "Owner oraz konta z uprawnieniem `core.app_access.manage` (w dowolnym zakresie) widzą wszystkie wpisy firmy; " +
      "pozostałe aktywne konta widzą wyłącznie własne wpisy. Domyślnie zwraca tylko aktywne dostępy.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      ...PAGE_PARAMETERS,
      {
        name: "accountId",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po identyfikatorze konta (UUID v7).",
        schema: UuidParam,
      },
      {
        name: "product",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po kluczu produktu (np. `timotime`).",
        schema: ProductKey,
      },
      {
        name: "includeRevoked",
        in: "query",
        required: false,
        description: "Czy uwzględnić wyłączone dostępy (`REVOKED`) — domyślnie `false`.",
        schema: IncludeRevokedParam,
      },
    ],
    dataSchemaName: "AppAccessList",
    dataSchema: AppAccessList,
    responseSchemaName: "AppAccessListResponse",
    responseDescription: "Strona listy dostępów kont do aplikacji.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  grantAppAccess: {
    method: "POST",
    path: `${API_PREFIX}/app-access`,
    operationId: "grantAppAccess",
    tag: "AppAccess",
    summary: "Włącz aplikację pracownikowi",
    description:
      "Włącza kontu dostęp do produktu, do którego firma ma aktywny `Entitlement` (ADR-0035); także kontu " +
      "`INVITED`, które użyje aplikacji po aktywacji (ADR-0118), ale nie wyłączonemu. " +
      "Wymaga roli Ownera albo uprawnienia `core.app_access.manage` obejmującego jednostki pracownika " +
      "(dla pracownika bez jednostek — w zakresie całej firmy).",
    auth: "bearer",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateAppAccess",
    requestBodySchema: CreateAppAccess,
    requestBodyDescription: "Identyfikator konta i klucz produktu.",
    dataSchemaName: "AppAccess",
    dataSchema: AppAccess,
    responseSchemaName: "AppAccessResponse",
    responseDescription: "Utworzony wpis dostępu konta do aplikacji.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  revokeAppAccess: {
    method: "DELETE",
    path: `${API_PREFIX}/app-access/{appAccessId}`,
    operationId: "revokeAppAccess",
    tag: "AppAccess",
    summary: "Wyłącz aplikację pracownikowi",
    description:
      "Oznacza dostęp konta do aplikacji jako `REVOKED` (z zachowaniem historii), podbija `authzRevision` " +
      "i zapisuje zdarzenie `organization.permissions.changed`. Wymaga roli Ownera albo `core.app_access.manage` " +
      "obejmującego jednostki pracownika.",
    auth: "bearer",
    successStatus: 204,
    envelope: false,
    parameters: [APP_ACCESS_ID_PARAM],
    responseDescription: "Dostęp konta do aplikacji został wyłączony.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listAuditLog: {
    method: "GET",
    path: `${API_PREFIX}/audit-log`,
    operationId: "listAuditLog",
    tag: "Audit",
    summary: "Dziennik zdarzeń firmy",
    description:
      "Zwraca stronicowaną listę wpisów centralnego dziennika zdarzeń firmy od najnowszych (`createdAt DESC, id DESC`), " +
      "z oknem retencji 730 dni (ADR-0039, ADR-0041). Wymaga uprawnienia `core.audit.read` w zakresie całej firmy " +
      "(`ORGANIZATION`) albo roli Ownera. Wrażliwe pola w `metadata` (tokeny, sekrety, hasła, skróty) są usuwane przed zwrotem.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      ...PAGE_PARAMETERS,
      {
        name: "actorAccountId",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po identyfikatorze konta aktora (UUID v7).",
        schema: UuidParam,
      },
      {
        name: "actorType",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po typie aktora (`ACCOUNT`, `OPERATOR`, `SYSTEM` albo `PRODUCT`).",
        schema: AuditActorType,
      },
      {
        name: "action",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po nazwie akcji (dokładne dopasowanie, np. `role.assigned`).",
        schema: AuditActionFilter,
      },
      {
        name: "resourceType",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po typie zasobu (np. `role_assignment`, `app_access`, `unit`).",
        schema: AuditResourceTypeFilter,
      },
      {
        name: "resourceId",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po identyfikatorze zasobu.",
        schema: AuditResourceIdFilter,
      },
      {
        name: "supportAccessGrantId",
        in: "query",
        required: false,
        description: "Opcjonalny filtr po zgodzie na dostęp serwisowy (UUID v7, ADR-0119).",
        schema: UuidParam,
      },
      {
        name: "from",
        in: "query",
        required: false,
        description:
          "Dolna granica czasu zdarzenia w formacie ISO 8601 ze strefą (włącznie, `createdAt >= from`; nie wcześniej niż 730 dni wstecz).",
        schema: IsoDatetime,
      },
      {
        name: "to",
        in: "query",
        required: false,
        description: "Górna granica czasu zdarzenia w formacie ISO 8601 ze strefą (włącznie, `createdAt <= to`).",
        schema: IsoDatetime,
      },
    ],
    dataSchemaName: "AuditLogEntryList",
    dataSchema: AuditLogEntryList,
    responseSchemaName: "AuditLogEntryListResponse",
    responseDescription: "Strona wpisów dziennika zdarzeń firmy.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  publishProductEvents: {
    method: "POST",
    path: `${API_PREFIX}/products/{productKey}/events`,
    operationId: "publishProductEvents",
    tag: "Events",
    summary: "Publikacja zdarzeń produktu w kanale zdarzeń",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:events.publish`, ADR-0105). Klient musi należeć do produktu `productKey` (`403`). Przyjmuje 1–50 kopert " +
      "`@monorise-team/events`; typ zdarzenia zaczyna się od klucza produktu (`422`), `data` ma najwyżej 16 KB, a każda " +
      "firma musi mieć aktywny dostęp do produktu (`403`). Zdarzenia trafiają do `outbox_events` ze źródłem równym " +
      "kluczowi produktu i są dostarczane innym produktom firmy (nigdy z powrotem do nadawcy). Zdarzenie skierowane " +
      "(pole `recipients`, ADR-0128) dostają tylko jego odbiorcy: musi mieć dokładnie tych, których jego typ ma w " +
      "`@monorise-team/events`, i dane zgodne ze schematem biblioteki (`422`). Ponowne wysłanie " +
      "zdarzenia o tym samym `id` i tej samej treści jest bezpieczne (liczone jako duplikat); ten sam `id` z inną " +
      "treścią daje `409`, dlatego operacja nie używa nagłówka `Idempotency-Key`. Zasada minimum danych: bez " +
      "wynagrodzeń, danych o zdrowiu i treści poczty. Jedyny wyjątek to suma kosztów pracy co najmniej trzech osób w " +
      "zdarzeniu skierowanym do FynraFinance.",
    auth: { scheme: "productOAuth", scopes: [EVENTS_PUBLISH_SCOPE] },
    idempotencyKey: false,
    successStatus: 202,
    envelope: true,
    parameters: [PRODUCT_KEY_PARAM],
    requestBodySchemaName: "PublishProductEventsRequest",
    requestBodySchema: PublishProductEventsRequest,
    requestBodyDescription: "Zdarzenia produktu (1–50 kopert).",
    dataSchemaName: "PublishProductEventsResult",
    dataSchema: PublishProductEventsResult,
    responseSchemaName: "PublishProductEventsResultResponse",
    responseDescription: "Liczba przyjętych zdarzeń i duplikatów.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  reportProductUsage: {
    method: "PUT",
    path: `${API_PREFIX}/products/{productKey}/usage/{organizationId}`,
    operationId: "reportProductUsage",
    tag: "Organization",
    summary: "Raport zużycia zasobu firmy z produktu",
    description:
      "Endpoint maszynowy dla serwerów produktów z plikami (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:usage.report`, ADR-0121). Klient musi należeć do produktu `productKey` (`403`), a firma musi mieć teraz " +
      "albo wcześniej dostęp do tego produktu (`403`). Produkt podaje całą bieżącą sumę (nie przyrost), więc raport " +
      "można bezpiecznie powtórzyć. Odpowiedź to stan całej firmy: suma ostatnich raportów wszystkich produktów, limit " +
      "i `state` (`OK`, `WARNING` od 80%, `EXCEEDED` od 100%). Po przekroczeniu progu Core wysyła e-mail do Ownera " +
      "i osób z `core.organization.manage`, każdy próg najwyżej raz na 30 dni; licznik zeruje się poniżej 75%.",
    auth: { scheme: "productOAuth", scopes: [USAGE_REPORT_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [PRODUCT_KEY_PARAM, ORGANIZATION_ID_PARAM],
    requestBodySchemaName: "ReportUsage",
    requestBodySchema: ReportUsage,
    requestBodyDescription: "Zasób i cała suma zużycia firmy w tym produkcie.",
    dataSchemaName: "UsageStatus",
    dataSchema: UsageStatus,
    responseSchemaName: "UsageStatusResponse",
    responseDescription: "Stan zasobu całej firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getProductInvoice: {
    method: "GET",
    path: `${API_PREFIX}/products/{productKey}/invoices/{organizationId}/{invoiceId}`,
    operationId: "getProductInvoice",
    tag: "Billing",
    summary: "Faktura za Monorise dla serwera produktu",
    description:
      "Endpoint maszynowy tylko dla FynraFinance (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:invoices.read`, ADR-0127). Produkt pyta o fakturę ze zdarzenia `billing.invoice.created`, które samo nie " +
      "niesie kwot ani numerów. Klient musi należeć do produktu `productKey`, a firma mieć aktywny dostęp do niego " +
      "(`403`). `pdf.url` to krótkotrwały adres pliku (5 minut).",
    auth: { scheme: "productOAuth", scopes: [INVOICES_READ_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [PRODUCT_KEY_PARAM, ORGANIZATION_ID_PARAM, INVOICE_ID_PARAM],
    dataSchemaName: "ProductInvoice",
    dataSchema: ProductInvoice,
    responseSchemaName: "ProductInvoiceResponse",
    responseDescription: "Faktura z adresem pliku PDF.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createProductAuditEntry: {
    method: "POST",
    path: `${API_PREFIX}/organizations/{organizationId}/audit-log`,
    operationId: "createProductAuditEntry",
    tag: "Audit",
    summary: "Wpis produktu we wspólnym dzienniku zdarzeń firmy",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:audit.write`, obsługuje nagłówek `Idempotency-Key`, ADR-0105). Akcja zaczyna się od klucza produktu " +
      "wywołującego klienta (`422`), opcjonalne `actorAccountId` musi być kontem tej firmy (`422`), `metadata` ma " +
      "najwyżej 4 KB i nie zawiera danych osobowych poza identyfikatorami (klucze z tokenami, sekretami, hasłami, " +
      "skrótami, nagłówkami autoryzacji i ciasteczkami Core usuwa przy zapisie), a firma musi mieć aktywny dostęp do " +
      "produktu (`403`). Wpis ma `actorType = PRODUCT` i jest widoczny w dzienniku Portalu razem z nazwą produktu. " +
      "Gdy `actorAccountId` to `sub` z tokenu wsparcia tego produktu (ADR-0119), Core zapisuje wpis operatora " +
      "(`actorType = OPERATOR`) z numerem zgody.",
    auth: { scheme: "productOAuth", scopes: [AUDIT_WRITE_SCOPE] },
    successStatus: 201,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM],
    requestBodySchemaName: "CreateProductAuditEntry",
    requestBodySchema: CreateProductAuditEntry,
    requestBodyDescription: "Wpis audytu produktu.",
    dataSchemaName: "ProductAuditLogResult",
    dataSchema: ProductAuditLogResult,
    responseSchemaName: "ProductAuditLogResultResponse",
    responseDescription: "Identyfikator i czas zapisanego wpisu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  createHrEmployee: {
    method: "POST",
    path: `${API_PREFIX}/organizations/{organizationId}/hr/employees`,
    operationId: "createHrEmployee",
    tag: "People",
    summary: "Zatrudnienie pracownika z produktu kadrowego",
    description:
      "Endpoint maszynowy tylko dla produktu kadrowego (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:employees.sync`, obsługuje nagłówek `Idempotency-Key`, ADR-0106). Tworzy pracownika bez konta: imię, " +
      "nazwisko, stanowisko, grafik i opcjonalny służbowy e-mail w zweryfikowanej domenie firmy (`422`). Firma musi " +
      "mieć aktywny dostęp do produktu (`403`). Zapisuje wpis w dzienniku firmy (`actorType = PRODUCT`) i zdarzenie " +
      "`organization.employee.created`; zaproszenie wysyła Portal.",
    auth: { scheme: "productOAuth", scopes: [EMPLOYEES_SYNC_SCOPE] },
    successStatus: 201,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM],
    requestBodySchemaName: "HrCreateEmployee",
    requestBodySchema: HrCreateEmployee,
    requestBodyDescription: "Dane zatrudnianego pracownika.",
    dataSchemaName: "Employee",
    dataSchema: Employee,
    responseSchemaName: "EmployeeResponse",
    responseDescription: "Utworzony pracownik.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  updateHrEmployee: {
    method: "PATCH",
    path: `${API_PREFIX}/organizations/{organizationId}/hr/employees/{employeeId}`,
    operationId: "updateHrEmployee",
    tag: "People",
    summary: "Zmiana pracownika z produktu kadrowego",
    description:
      "Endpoint maszynowy tylko dla produktu kadrowego (zakres `core:employees.sync`, ADR-0106). Zmienia imię, " +
      "nazwisko, stanowisko, grafik `workSchedule` i status zatrudnienia (`ACTIVE`/`FORMER`; koniec umowy to " +
      "`FORMER`). Nie zmienia konta: koniec umowy nie wyłącza logowania, Portal pokazuje podpowiedź. Zanonimizowany " +
      "pracownik daje `409`, nieznany `404`, firma bez aktywnego dostępu `403`. Zmiana bez efektu niczego nie zapisuje; " +
      "inaczej wpis w dzienniku (`actorType = PRODUCT`) i zdarzenie `organization.employee.updated`.",
    auth: { scheme: "productOAuth", scopes: [EMPLOYEES_SYNC_SCOPE] },
    successStatus: 200,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM, EMPLOYEE_ID_PARAM],
    requestBodySchemaName: "HrUpdateEmployee",
    requestBodySchema: HrUpdateEmployee,
    requestBodyDescription: "Zmieniane pola pracownika.",
    dataSchemaName: "Employee",
    dataSchema: Employee,
    responseSchemaName: "EmployeeResponse",
    responseDescription: "Pracownik po zmianie.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  sendNotification: {
    method: "POST",
    path: `${API_PREFIX}/organizations/{organizationId}/notifications`,
    operationId: "sendNotification",
    tag: "Notifications",
    summary: "Zleć wysyłkę powiadomienia przez produkt",
    description:
      "Endpoint maszynowy dla serwerów produktów (token OAuth 2.1 `client_credentials` z zakresem " +
      "`core:notifications.send`, obsługuje nagłówek `Idempotency-Key`). Weryfikuje własność kategorii przez produkt " +
      "wywołującego klienta (`403`), aktywny `Entitlement` firmy (`403`) oraz origin `actionUrl` zgodny z `uri` " +
      "klienta OAuth (`422`). Gdy odbiorca nie jest aktywnym pracownikiem firmy z aktywnym kontem i dostępem do " +
      "produktu, zwraca `202` ze statusem `SKIPPED` i powodem `NO_ACCESS` (bez zdradzania szczegółów); wyłączona " +
      "kategoria daje `202` `SKIPPED` / `PREFERENCE_OFF`. W pozostałych przypadkach zapisuje powiadomienie `QUEUED` " +
      "wraz z zadaniem w `mail_outbox` w jednej transakcji i zwraca `202`. Opcjonalne `push` to krótka treść na " +
      "telefon i ścieżka w aplikacji (ADR-0124): idzie na każdy telefon odbiorcy z aplikacją produktu, niezależnie " +
      "od ustawienia e-maila, a dla kategorii bez push daje `422`. Status odpowiedzi opisuje tylko e-mail.",
    auth: { scheme: "productOAuth", scopes: [NOTIFICATIONS_SEND_SCOPE] },
    successStatus: 202,
    envelope: true,
    parameters: [ORGANIZATION_ID_PARAM],
    requestBodySchemaName: "CreateNotification",
    requestBodySchema: CreateNotification,
    requestBodyDescription: "Dane powiadomienia zlecanego przez produkt.",
    dataSchemaName: "NotificationResult",
    dataSchema: NotificationResult,
    responseSchemaName: "NotificationResultResponse",
    responseDescription: "Wynik przyjęcia powiadomienia (`QUEUED` albo `SKIPPED`).",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  listMyNotificationPreferences: {
    method: "GET",
    path: `${API_PREFIX}/me/notification-preferences`,
    operationId: "listMyNotificationPreferences",
    tag: "Notifications",
    summary: "Lista ustawień powiadomień zalogowanego użytkownika",
    description:
      "Zwraca kategorie powiadomień kanału logowania (zawsze włączone, bez możliwości wyłączenia), kategorię " +
      "`billing` tylko dla Ownera (bez możliwości wyłączenia) i osób z `core.organization.manage` oraz kategorie " +
      "produktów, do których bieżąca firma ma aktywny `Entitlement`, wraz z bieżącym stanem dla konta: `enabled` dla " +
      "e-maila i `pushEnabled` dla telefonu (brak zapisu oznacza włączone, `null` kategorię bez powiadomień push).",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "NotificationPreferenceList",
    dataSchema: NotificationPreferenceList,
    responseSchemaName: "NotificationPreferenceListResponse",
    responseDescription: "Lista kategorii powiadomień wraz z ustawieniami konta.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  updateMyNotificationPreference: {
    method: "PUT",
    path: `${API_PREFIX}/me/notification-preferences/{category}`,
    operationId: "updateMyNotificationPreference",
    tag: "Notifications",
    summary: "Zmień ustawienie kategorii powiadomień",
    description:
      "Włącza albo wyłącza opcjonalną kategorię powiadomień zalogowanego konta w bieżącej firmie, osobno dla e-maila " +
      "(`enabled`) i telefonu (`pushEnabled`); pominięte pole zostaje bez zmian. Każda zmiana zapisuje wpis " +
      "`notification.preference_changed` w dzienniku zdarzeń. Zwraca `422 VALIDATION_FAILED` dla nieznanych " +
      "kategorii, kategorii obowiązkowych (np. `security`, `account`) i `pushEnabled` w kategorii bez push.",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    parameters: [NOTIFICATION_CATEGORY_PARAM],
    requestBodySchemaName: "UpdateNotificationPreference",
    requestBodySchema: UpdateNotificationPreference,
    requestBodyDescription: "Nowy stan włączenia powiadomień w tej kategorii.",
    dataSchemaName: "NotificationPreference",
    dataSchema: NotificationPreference,
    responseSchemaName: "NotificationPreferenceResponse",
    responseDescription: "Zaktualizowane ustawienie kategorii powiadomień.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  registerMyPushDevice: {
    method: "POST",
    path: `${API_PREFIX}/me/push-devices`,
    operationId: "registerMyPushDevice",
    tag: "Notifications",
    summary: "Zapisz telefon do powiadomień push",
    description:
      "Zapisuje telefon zalogowanej osoby albo odświeża jego ostatnie użycie; aplikacja woła to przy każdym " +
      "otwarciu. Osoba, firma i aplikacja pochodzą z tokenu, a zapisać telefon może tylko aplikacja na telefon " +
      "(`403 PERMISSION_DENIED`) z trwającym logowaniem (`401 UNAUTHENTICATED`). Telefon zapisany wcześniej na " +
      "inną osobę przechodzi na tę, która się na nim zalogowała. Znika po wylogowaniu, wyłączeniu konta, resecie " +
      "hasła albo MFA i po 30 dniach bez otwarcia aplikacji (ADR-0124).",
    auth: "bearer",
    successStatus: 200,
    envelope: true,
    requestBodySchemaName: "RegisterPushDevice",
    requestBodySchema: RegisterPushDevice,
    requestBodyDescription: "Identyfikator telefonu z Expo i system telefonu.",
    dataSchemaName: "PushDevice",
    dataSchema: PushDevice,
    responseSchemaName: "PushDeviceResponse",
    responseDescription: "Zapisany telefon, bez identyfikatora z Expo.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      403: ["PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  removeMyPushDevice: {
    method: "DELETE",
    path: `${API_PREFIX}/me/push-devices/{deviceId}`,
    operationId: "removeMyPushDevice",
    tag: "Notifications",
    summary: "Usuń telefon z powiadomień push",
    description:
      "Usuwa telefon zalogowanej osoby, np. przy wylogowaniu z aplikacji. Cudzy i nieistniejący telefon dają " +
      "`404 NOT_FOUND` (ADR-0124).",
    auth: "bearer",
    successStatus: 204,
    envelope: false,
    parameters: [PUSH_DEVICE_ID_PARAM],
    responseDescription: "Telefon został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED", "ACCOUNT_DEACTIVATED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
    },
  },
  getUnsubscribeNotificationPage: {
    method: "GET",
    path: `${API_PREFIX}/notifications/unsubscribe/{token}`,
    operationId: "getUnsubscribeNotificationPage",
    tag: "Notifications",
    summary: "Strona potwierdzenia wypisania z kategorii powiadomień",
    description:
      "Publiczna strona HTML otwierana po kliknięciu linku wypisania w stopce wiadomości e-mail. " +
      "Żądanie `GET` nigdy nie zmienia ustawień (chroni przed automatycznym otwieraniem linków przez skanery poczty): " +
      "wyświetla nazwę kategorii i firmy oraz formularz z przyciskiem wysyłającym `POST` na ten sam adres. " +
      "Nieprawidłowy, zmanipulowany albo nieaktywny link zwraca neutralną stronę HTML ze statusem `404`.",
    auth: false,
    successStatus: 200,
    envelope: false,
    responseContentType: "text/html",
    parameters: [UNSUBSCRIBE_TOKEN_PARAM],
    responseDescription: "Strona HTML z formularzem potwierdzenia wyłączenia powiadomień.",
    errors: {
      404: ["NOT_FOUND"],
      500: ["INTERNAL_ERROR"],
    },
  },
  unsubscribeNotification: {
    method: "POST",
    path: `${API_PREFIX}/notifications/unsubscribe/{token}`,
    operationId: "unsubscribeNotification",
    tag: "Notifications",
    summary: "Jednoklikowe wypisanie z kategorii powiadomień (RFC 8058)",
    description:
      "Publiczny endpoint jednoklikowego wypisania (RFC 8058 `List-Unsubscribe-Post: List-Unsubscribe=One-Click`; " +
      "przyjmuje `application/x-www-form-urlencoded`, `multipart/form-data` lub puste żądanie). " +
      "Nie wymaga tokenu dostępu — dowodem jest podpisany token HMAC-SHA256 sprawdzany w stałym czasie. Ustawia " +
      "`enabled = false` dla kanału `EMAIL` i zapisuje wpis audytu `notification.preference_changed` (tylko przy " +
      "faktycznej zmianie wartości). Gdy żądanie akceptuje `text/html` (formularz ze strony potwierdzenia), " +
      "zwraca stronę HTML z potwierdzeniem albo neutralny komunikat `404`; klienci jednoklikowi dostają JSON. " +
      "Nieprawidłowy, zmanipulowany albo nieaktywny token zwraca `404 NOT_FOUND`.",
    auth: false,
    successStatus: 200,
    envelope: true,
    htmlResponse: true,
    parameters: [UNSUBSCRIBE_TOKEN_PARAM],
    dataSchemaName: "UnsubscribeNotificationResult",
    dataSchema: UnsubscribeNotificationResult,
    responseSchemaName: "UnsubscribeNotificationResponse",
    responseDescription: "Powiadomienia e-mail dla wskazanej kategorii zostały wyłączone.",
    errors: {
      404: ["NOT_FOUND"],
      500: ["INTERNAL_ERROR"],
    },
  },
} as const satisfies Record<string, RouteDefinition>;

export const ROUTE_LIST: readonly RouteDefinition[] = Object.values(ROUTES);
