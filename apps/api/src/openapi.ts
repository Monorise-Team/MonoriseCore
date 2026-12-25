import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AccountStatus,
  ApiErrorBody,
  ApiErrorDetail,
  ApiErrorResponse,
  ApiListMeta,
  apiListSuccessSchema,
  ApiMeta,
  apiSuccessSchema,
  AppAccess,
  AppAccessStatus,
  AuditActorType,
  AuditLogEntry,
  CalendarDate,
  CalendarDay,
  CalendarDayKind,
  CalendarYear,
  ClaimedDataExport,
  CompleteDataExportPart,
  CompletedDataExportPart,
  CopyRole,
  CreateAppAccess,
  CreateDataExportFile,
  CreateEmployee,
  CreateInvitation,
  CreateNotification,
  CreateOrganizationDayOff,
  CreateOrganizationDomain,
  CreateProductResourceRole,
  CreateRole,
  CreateRoleAssignment,
  CreateRoleFromScratch,
  CreateUnit,
  DataExport,
  DataExportDownload,
  DataExportFile,
  DataExportFileUpload,
  DataExportPart,
  DataExportStatus,
  AUDIT_WRITE_SCOPE,
  DATA_REQUESTS_WRITE_SCOPE,
  DIRECTORY_READ_SCOPE,
  EMPLOYEES_SYNC_SCOPE,
  EVENTS_PUBLISH_SCOPE,
  EVENTS_READ_SCOPE,
  INVOICES_READ_SCOPE,
  USAGE_REPORT_SCOPE,
  DirectoryCalendar,
  DirectoryEmployee,
  DirectoryOrganization,
  DirectoryUnit,
  DirectoryUnitMember,
  DomainName,
  DomainStatus,
  Employee,
  EmployeeStatus,
  Entitlement,
  EntitlementSourceType,
  EntitlementStatus,
  EntitlementSuspendedReason,
  ErrorCode,
  GrantScope,
  Health,
  IDEMPOTENCY_REPLAYED_HEADER,
  Invitation,
  InvitationDelivery,
  InvitationStatus,
  MailDeliveryStatus,
  Me,
  NotificationCategoryKey,
  NotificationMailChannel,
  NotificationPreference,
  NotificationResult,
  NotificationSkipReason,
  NotificationStatus,
  NOTIFICATIONS_SEND_SCOPE,
  Organization,
  OrganizationCalendar,
  OrganizationDayOff,
  OrganizationDomain,
  OrganizationOwner,
  OrganizationStatus,
  Permission,
  PermissionGrant,
  PermissionManifestEntry,
  PERMISSIONS_READ_SCOPE,
  PERMISSIONS_REGISTER_SCOPE,
  PermissionSnapshot,
  ProductKey,
  ProductResourceRole,
  PutUnitMember,
  RegisterPermissionsResult,
  RegisterRoleTemplatesResult,
  RESOURCE_ROLES_WRITE_SCOPE,
  ResourceRoleId,
  Role,
  RoleAssignment,
  RoleTemplateKey,
  RoleTemplateManifestEntry,
  ScopeType,
  SnapshotUnit,
  TimeZone,
  TransferOrganizationOwner,
  Unit,
  UnitMember,
  UnitMembershipRole,
  UnitStatus,
  UnitType,
  UnsubscribeNotificationResult,
  UpdateEmployee,
  UpdateNotificationPreference,
  UpdateOrganization,
  UpdateRole,
  UpdateUnit,
  VerifyOrganizationDomain,
  WeekendHoliday,
  WorkSchedule,
} from "@core/contracts";
import { z } from "zod";
import {
  IDEMPOTENCY_KEY_PARAMETER,
  OpenApiDocument,
  ROUTE_LIST,
  supportsIdempotencyKey,
  TAGS,
  type ErrorStatus,
  type ParameterDefinition,
  type RouteDefinition,
  type TagDefinition,
} from "./routes.js";

const ROOT_PACKAGE_JSON_PATH = resolve(import.meta.dirname, "../../../package.json");

const ERROR_STATUS_SUMMARY: Record<ErrorStatus, string> = {
  400: "Nieprawidłowe żądanie",
  401: "Brak albo nieważny token dostępu albo wyłączone konto",
  403: "Brak uprawnień",
  404: "Nie znaleziono zasobu",
  409: "Konflikt stanu zasobu",
  422: "Błędne dane wejściowe",
  429: "Przekroczony limit zapytań",
  500: "Wewnętrzny błąd serwera",
};

const METHOD_ORDER = ["get", "post", "put", "patch", "delete"] as const;

export type OpenApiSecurityScheme =
  | {
      type: "http";
      scheme: "bearer";
      bearerFormat: string;
      description: string;
    }
  | {
      type: "oauth2";
      description: string;
      flows: {
        clientCredentials: {
          tokenUrl: string;
          scopes: Record<string, string>;
        };
      };
    };

export interface OpenApiSpec {
  openapi: "3.1.0";
  info: {
    title: string;
    version: string;
    summary: string;
    description: string;
    license: {
      name: string;
      identifier: string;
    };
  };
  servers: { url: string; description: string }[];
  tags: { name: string; description: string }[];
  paths: Record<string, Record<string, OpenApiOperation>>;
  components: {
    securitySchemes: Record<string, OpenApiSecurityScheme>;
    schemas: Record<string, Record<string, unknown>>;
  };
}

export interface OpenApiParameterObject {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  description: string;
  schema: Record<string, unknown>;
}

export interface OpenApiHeaderObject {
  description: string;
  required?: boolean;
  schema: Record<string, unknown>;
}

export interface OpenApiRequestBodyObject {
  required: true;
  description?: string;
  content: {
    "application/json": {
      schema: { $ref: string };
    };
  };
}

export interface OpenApiResponseObject {
  description: string;
  headers?: Record<string, OpenApiHeaderObject>;
  content?: {
    "application/json"?: {
      schema: { $ref: string };
    };
    "text/html"?: {
      schema: { type: "string" };
    };
  };
}

export interface OpenApiOperation {
  tags: string[];
  operationId: string;
  summary: string;
  description?: string;
  security?: Record<string, string[]>[];
  parameters?: OpenApiParameterObject[];
  requestBody?: OpenApiRequestBodyObject;
  responses: Record<string, OpenApiResponseObject>;
}

function readRootVersion(): string {
  const raw = readFileSync(ROOT_PACKAGE_JSON_PATH, "utf8");
  const parsed = JSON.parse(raw) as { version?: unknown };
  if (typeof parsed.version !== "string" || !parsed.version) {
    throw new Error(`Brak poprawnego pola "version" w ${ROOT_PACKAGE_JSON_PATH}`);
  }
  return parsed.version;
}

function stripSchemaMeta(schema: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "$schema" || key === "$id") continue;
    result[key] = value;
  }
  return result;
}

/** Schematy koperty i błędów, wspólne dla obu opisów API. */
const COMMON_SCHEMAS = { ErrorCode, ApiErrorDetail, ApiErrorBody, ApiMeta, ApiListMeta, ApiErrorResponse };

/** Schematy z własną nazwą w `components/schemas`; pozostałe nazywają trasy. */
const CORE_SCHEMAS = {
  Health,
  OpenApiDocument,
  OrganizationStatus,
  DomainStatus,
  DomainName,
  OrganizationDomain,
  TimeZone,
  Organization,
  UpdateOrganization,
  CreateOrganizationDomain,
  VerifyOrganizationDomain,
  OrganizationOwner,
  TransferOrganizationOwner,
  CalendarYear,
  CalendarDate,
  CalendarDayKind,
  CalendarDay,
  WeekendHoliday,
  OrganizationCalendar,
  OrganizationDayOff,
  CreateOrganizationDayOff,
  EmployeeStatus,
  WorkSchedule,
  Employee,
  CreateEmployee,
  UpdateEmployee,
  InvitationStatus,
  MailDeliveryStatus,
  InvitationDelivery,
  Invitation,
  CreateInvitation,
  AccountStatus,
  Me,
  UnitType,
  UnitStatus,
  UnitMembershipRole,
  Unit,
  CreateUnit,
  UpdateUnit,
  UnitMember,
  PutUnitMember,
  ProductKey,
  PermissionManifestEntry,
  RegisterPermissionsResult,
  Permission,
  RoleTemplateKey,
  RoleTemplateManifestEntry,
  RegisterRoleTemplatesResult,
  Role,
  CreateRoleFromScratch,
  CopyRole,
  CreateRole,
  UpdateRole,
  ScopeType,
  RoleAssignment,
  CreateRoleAssignment,
  ResourceRoleId,
  ProductResourceRole,
  CreateProductResourceRole,
  EntitlementSourceType,
  EntitlementStatus,
  EntitlementSuspendedReason,
  Entitlement,
  AppAccessStatus,
  AppAccess,
  CreateAppAccess,
  AuditActorType,
  AuditLogEntry,
  GrantScope,
  PermissionGrant,
  SnapshotUnit,
  PermissionSnapshot,
  DirectoryUnit,
  DirectoryUnitMember,
  DirectoryEmployee,
  DirectoryOrganization,
  DirectoryCalendar,
  NotificationCategoryKey,
  NotificationMailChannel,
  NotificationStatus,
  NotificationSkipReason,
  CreateNotification,
  NotificationResult,
  NotificationPreference,
  UpdateNotificationPreference,
  UnsubscribeNotificationResult,
  DataExportStatus,
  DataExportFile,
  DataExportPart,
  DataExport,
  DataExportDownload,
  ClaimedDataExport,
  CreateDataExportFile,
  DataExportFileUpload,
  CompleteDataExportPart,
  CompletedDataExportPart,
};

function buildSchemaRegistry(routes: readonly RouteDefinition[], schemas: Readonly<Record<string, z.ZodType>>) {
  const registry = z.registry<{ id: string }>();
  const idBySchema = new Map<z.ZodType, string>();
  const register = (id: string, schema: z.ZodType) => {
    if (!registry.has(schema)) {
      registry.add(schema, { id });
      idBySchema.set(schema, id);
    }
  };
  for (const [id, schema] of Object.entries({ ...COMMON_SCHEMAS, ...schemas })) register(id, schema);

  for (const route of routes) {
    if (route.requestBodySchemaName && route.requestBodySchema) {
      register(route.requestBodySchemaName, route.requestBodySchema);
    }
    if (route.dataSchemaName && route.dataSchema) {
      register(route.dataSchemaName, route.dataSchema);
      if (route.envelope && route.responseSchemaName) {
        const envelopeSchema =
          route.paginated || route.listEnvelope
            ? apiListSuccessSchema(route.dataSchema)
            : apiSuccessSchema(route.dataSchema);
        register(route.responseSchemaName, envelopeSchema);
      }
    }
  }

  return { registry, idBySchema };
}

function buildComponentSchemas(registry: ReturnType<typeof buildSchemaRegistry>["registry"]) {
  const generated = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    uri: (id) => `#/components/schemas/${id}`,
  });

  const sorted: Record<string, Record<string, unknown>> = {};
  for (const name of Object.keys(generated.schemas).sort()) {
    const schema = generated.schemas[name];
    if (schema) sorted[name] = stripSchemaMeta(schema as Record<string, unknown>);
  }
  return sorted;
}

function buildParameter(
  param: ParameterDefinition,
  idBySchema: ReadonlyMap<z.ZodType, string>,
): OpenApiParameterObject {
  const registeredId = idBySchema.get(param.schema);
  const schema = registeredId
    ? { $ref: `#/components/schemas/${registeredId}` }
    : stripSchemaMeta(z.toJSONSchema(param.schema, { target: "draft-2020-12" }) as Record<string, unknown>);
  return {
    name: param.name,
    in: param.in,
    required: param.required,
    description: param.description,
    schema,
  };
}

function describeError(status: ErrorStatus, codes: readonly string[]): string {
  const base = ERROR_STATUS_SUMMARY[status];
  return codes.length > 0 ? `${base} (${codes.join(", ")}).` : `${base}.`;
}

const IDEMPOTENCY_REPLAYED_RESPONSE_HEADER: OpenApiHeaderObject = {
  description:
    "Ustawiany na `true`, gdy odpowiedź została odtworzona z zapisanego wyniku dla przekazanego nagłówka `Idempotency-Key`.",
  required: false,
  schema: {
    type: "string",
    enum: ["true"],
  },
};

function mergeErrorCodes(existing: readonly string[] | undefined, extra: readonly string[]): string[] {
  const merged = new Set<string>(existing ?? []);
  for (const code of extra) merged.add(code);
  return [...merged];
}

function buildOperation(route: RouteDefinition, idBySchema: ReadonlyMap<z.ZodType, string>): OpenApiOperation {
  const responses: Record<string, OpenApiResponseObject> = {};
  const isIdempotent = supportsIdempotencyKey(route);
  const replayHeaders = isIdempotent
    ? { [IDEMPOTENCY_REPLAYED_HEADER]: IDEMPOTENCY_REPLAYED_RESPONSE_HEADER }
    : undefined;

  if (route.successStatus === 204) {
    responses["204"] = {
      description: route.responseDescription,
      ...(replayHeaders ? { headers: replayHeaders } : {}),
    };
  } else if (route.responseContentType === "text/html") {
    responses[String(route.successStatus)] = {
      description: route.responseDescription,
      ...(replayHeaders ? { headers: replayHeaders } : {}),
      content: {
        "text/html": {
          schema: { type: "string" },
        },
      },
    };
  } else {
    const successSchemaName =
      route.envelope && route.responseSchemaName ? route.responseSchemaName : route.dataSchemaName;
    if (!successSchemaName) {
      throw new Error(`Brak schematu odpowiedzi dla operacji ${route.operationId}`);
    }
    responses[String(route.successStatus)] = {
      description: route.responseDescription,
      ...(replayHeaders ? { headers: replayHeaders } : {}),
      content: {
        "application/json": {
          schema: { $ref: `#/components/schemas/${successSchemaName}` },
        },
        ...(route.htmlResponse ? { "text/html": { schema: { type: "string" as const } } } : {}),
      },
    };
  }

  const effectiveErrors: Partial<Record<ErrorStatus, readonly string[]>> = { ...route.errors };
  if (isIdempotent) {
    effectiveErrors[400] = mergeErrorCodes(effectiveErrors[400], ["VALIDATION_FAILED"]);
    effectiveErrors[409] = mergeErrorCodes(effectiveErrors[409], ["CONFLICT"]);
  }

  const errorStatuses = Object.keys(effectiveErrors)
    .map(Number)
    .sort((a, b) => a - b) as ErrorStatus[];

  for (const status of errorStatuses) {
    const codes = effectiveErrors[status];
    if (!codes) continue;
    if (route.responseContentType === "text/html" && status === 404) {
      responses[String(status)] = {
        description: describeError(status, codes),
        content: {
          "text/html": {
            schema: { type: "string" },
          },
        },
      };
      continue;
    }
    responses[String(status)] = {
      description: describeError(status, codes),
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ApiErrorResponse" },
        },
        ...(route.htmlResponse && status === 404 ? { "text/html": { schema: { type: "string" as const } } } : {}),
      },
    };
  }

  const rawParameters: ParameterDefinition[] = [...(route.parameters ?? [])];
  if (
    isIdempotent &&
    !rawParameters.some((param) => param.in === "header" && param.name === IDEMPOTENCY_KEY_PARAMETER.name)
  ) {
    rawParameters.push(IDEMPOTENCY_KEY_PARAMETER);
  }

  const parameters =
    rawParameters.length > 0 ? rawParameters.map((param) => buildParameter(param, idBySchema)) : undefined;

  const requestBody: OpenApiRequestBodyObject | undefined = route.requestBodySchemaName
    ? {
        required: true,
        ...(route.requestBodyDescription ? { description: route.requestBodyDescription } : {}),
        content: {
          "application/json": {
            schema: { $ref: `#/components/schemas/${route.requestBodySchemaName}` },
          },
        },
      }
    : undefined;

  const security: Record<string, string[]>[] | undefined =
    route.auth === false
      ? undefined
      : route.auth === "bearer"
        ? [{ bearerAuth: [] }]
        : [{ [route.auth.scheme]: [...route.auth.scopes] }];

  const operation: OpenApiOperation = {
    tags: [route.tag],
    operationId: route.operationId,
    summary: route.summary,
    ...(route.description ? { description: route.description } : {}),
    ...(security ? { security } : {}),
    ...(parameters ? { parameters } : {}),
    ...(requestBody ? { requestBody } : {}),
    responses,
  };

  return operation;
}

function buildPaths(
  routes: readonly RouteDefinition[],
  idBySchema: ReadonlyMap<z.ZodType, string>,
): Record<string, Record<string, OpenApiOperation>> {
  const grouped = new Map<string, Map<string, OpenApiOperation>>();
  for (const route of routes) {
    const method = route.method.toLowerCase();
    const methods = grouped.get(route.path) ?? new Map<string, OpenApiOperation>();
    methods.set(method, buildOperation(route, idBySchema));
    grouped.set(route.path, methods);
  }

  const paths: Record<string, Record<string, OpenApiOperation>> = {};
  for (const path of [...grouped.keys()].sort()) {
    const methods = grouped.get(path);
    if (!methods) continue;
    const item: Record<string, OpenApiOperation> = {};
    for (const method of METHOD_ORDER) {
      const operation = methods.get(method);
      if (operation) item[method] = operation;
    }
    paths[path] = item;
  }
  return paths;
}

export interface ApiDescription {
  title: string;
  summary: string;
  description: string;
  routes: readonly RouteDefinition[];
  tags: readonly TagDefinition[];
  schemas: Readonly<Record<string, z.ZodType>>;
  securitySchemes: Record<string, OpenApiSecurityScheme>;
}

/** Buduje deterministyczny opis OpenAPI 3.1.0 z katalogu ścieżek i schematów Zod. */
export function describeApi(api: ApiDescription): OpenApiSpec {
  const usedTags = new Set(api.routes.map((route) => route.tag));
  const { registry, idBySchema } = buildSchemaRegistry(api.routes, api.schemas);

  return {
    openapi: "3.1.0",
    info: {
      title: api.title,
      version: readRootVersion(),
      summary: api.summary,
      description: api.description,
      license: {
        name: "Proprietary, all rights reserved",
        identifier: "LicenseRef-Proprietary",
      },
    },
    servers: [
      { url: "http://localhost:3200", description: "Lokalnie" },
      { url: "https://api.monorise.studio", description: "Produkcja (planowana)" },
    ],
    tags: api.tags
      .filter((tag) => usedTags.has(tag.name))
      .map((tag) => ({ name: tag.name, description: tag.description })),
    paths: buildPaths(api.routes, idBySchema),
    components: { securitySchemes: api.securitySchemes, schemas: buildComponentSchemas(registry) },
  };
}

/**
 * Buduje deterministyczny opis OpenAPI 3.1.0 dla Core API na podstawie katalogu ścieżek i schematów Zod.
 * Ten dokument jest jedynym źródłem dla generatora klienta `@monorise-team/sdk`.
 */
export function buildOpenApiDocument(): OpenApiSpec {
  return describeApi({
    title: "Monorise Core API",
    summary: "Core API platformy Monorise: tożsamość, firma, pracownicy, struktura, role, uprawnienia i stan usługi.",
    description:
      "Opis Core API wygenerowany automatycznie z kodu (katalog ścieżek i schematy Zod) i źródło prawdy " +
      "dla generowanego klienta `@monorise-team/sdk`. Wszystkie odpowiedzi ustawiają nagłówek `Cache-Control: no-store` " +
      "i używają koperty `{ data, meta, error }` (ADR-0044), z wyjątkiem `GET /core/v1/openapi.json`, który zwraca " +
      "czysty dokument OpenAPI JSON, oraz odpowiedzi `204 No Content`. Nieznane ścieżki zwracają status `404` z kodem " +
      "`NOT_FOUND` w kopercie błędu.",
    routes: ROUTE_LIST,
    tags: TAGS,
    schemas: CORE_SCHEMAS,
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Token dostępu JWT (EdDSA) z auth.monorise.studio, ważny 5 minut (ADR-0023).",
      },
      productOAuth: {
        type: "oauth2",
        description: "Token maszynowy OAuth 2.1 (client_credentials, JWT EdDSA) wydany dla poufnego klienta produktu.",
        flows: {
          clientCredentials: {
            tokenUrl: "https://auth.monorise.studio/api/auth/oauth2/token",
            scopes: {
              [PERMISSIONS_REGISTER_SCOPE]: "Rejestracja manifestu uprawnień i gotowych ról produktu w Core.",
              [PERMISSIONS_READ_SCOPE]: "Odczyt migawki uprawnień konta dla wskazanego produktu w Core.",
              [DIRECTORY_READ_SCOPE]: "Odczyt katalogu pracowników i członkostw w jednostkach dla serwera produktu.",
              [EVENTS_READ_SCOPE]: "Odczyt kanału zdarzeń Core dla firm z dostępem do produktu.",
              [NOTIFICATIONS_SEND_SCOPE]: "Zlecanie wysyłki powiadomień e-mail produktu przez moduł powiadomień Core.",
              [RESOURCE_ROLES_WRITE_SCOPE]:
                "Nadawanie i odbieranie gotowych ról produktu w zakresie RESOURCE w imieniu użytkownika (ADR-0109).",
              [EVENTS_PUBLISH_SCOPE]: "Publikowanie zdarzeń produktu w kanale zdarzeń Core (ADR-0105).",
              [AUDIT_WRITE_SCOPE]: "Dopisywanie wpisów produktu do dziennika firmy (ADR-0100).",
              [EMPLOYEES_SYNC_SCOPE]: "Zapis zmian kadrowych z HiraHR w Core (ADR-0106).",
              [USAGE_REPORT_SCOPE]: "Zgłaszanie zajętego miejsca na pliki firmy (ADR-0121).",
              [INVOICES_READ_SCOPE]: "Odczyt faktur za Monorise, tylko dla FynraFinance (ADR-0127).",
              [DATA_REQUESTS_WRITE_SCOPE]:
                "Potwierdzanie usunięcia danych osoby i przekazywanie części eksportu danych firmy (ADR-0120).",
            },
          },
        },
      },
    },
  });
}

export function serializeOpenApiDocument(document: OpenApiSpec = buildOpenApiDocument()): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}
