/**
 * Kontrakt Core API (`https://api.monorise.studio/core/v1`) i serwera logowania (`https://auth.monorise.studio`).
 * Format odpowiedzi jak w standardzie API Monorise (ADR-0044): `{ data, meta, error }`.
 */
import { EVENT_RECIPIENTS_MAX, EVENT_SOURCE_PATTERN } from "@monorise-team/events";
import {
  grantScopeSchema,
  permissionGrantSchema,
  permissionKeySchema,
  permissionManifestEntrySchema,
  permissionManifestSchema,
  permissionSnapshotSchema,
  productNameSchema,
  snapshotUnitSchema,
} from "@monorise-team/permissions";
import { z } from "zod";

export {
  canManageOrganizationAssignments,
  canManageOrganizationSnapshot,
  CORE_PERMISSION_MANIFEST,
  CORE_PERMISSIONS,
  CORE_READ_ONLY_PERMISSIONS,
  CORE_ROLE_TEMPLATES,
  type CorePermissionKey,
  type RawRoleAssignmentRecord,
} from "./permissions.js";

export {
  CreateNotification,
  getNotificationCategory,
  hasUnsafeUrlChars,
  NOTIFICATION_ACTION_URL_MAX_LENGTH,
  NOTIFICATION_BODY_MAX_LENGTH,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_KEYS,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_MAIL_CHANNELS,
  NOTIFICATION_SKIP_REASONS,
  NOTIFICATION_STATUSES,
  NOTIFICATION_TITLE_MAX_LENGTH,
  NotificationCategoryKey,
  NotificationChannel,
  NotificationMailChannel,
  NotificationPreference,
  NotificationPush,
  NotificationResult,
  NotificationSkipReason,
  NotificationStatus,
  NOTIFICATIONS_SEND_SCOPE,
  UnsubscribeNotificationResult,
  UpdateNotificationPreference,
  type NotificationCategoryDefinition,
} from "./notifications.js";

export {
  BillingProfile,
  BillingProfileResult,
  isValidEuVatNumber,
  isValidNip,
  normalizeTaxId,
  UpdateBillingProfile,
} from "./billing.js";

export { parseTrustedProxies } from "./network.js";
export { PUSH_PLATFORMS, PUSH_TOKEN_REGEX, PushDevice, PushPlatform, RegisterPushDevice } from "./push-devices.js";

export {
  CALENDAR_DAY_KINDS,
  CalendarDate,
  CalendarDay,
  CalendarDayKind,
  CalendarYear,
  CreateOrganizationDayOff,
  DirectoryCalendar,
  easterSunday,
  isIsoDateSaturday,
  isValidIsoCalendarDate,
  MAX_CALENDAR_YEAR,
  MIN_CALENDAR_YEAR,
  ORGANIZATION_DAY_OFF_NAME_MAX_LENGTH,
  OrganizationCalendar,
  OrganizationDayOff,
  polishPublicHolidays,
  polishSaturdayHolidays,
  WeekendHoliday,
  type PublicHoliday,
} from "./calendar.js";

export {
  AccountEventData,
  AppAccessEventData,
  CORE_EVENT_CATALOG,
  DataDeletionRequestedEventData,
  DataExportRequestedEventData,
  EmployeeAnonymizedEventData,
  EmployeeCreatedEventData,
  EmployeeUpdatedEventData,
  ORGANIZATION_UPDATED_FIELDS,
  OrganizationCalendarUpdatedData,
  OrganizationUpdatedData,
  OrganizationUpdatedField,
  UnitEventData,
  UnitMemberAddedEventData,
  UnitMemberEventData,
  billingInvoiceCreated,
  organizationAccountActivated,
  organizationAccountDeactivated,
  organizationAccountInvited,
  organizationAccountReactivated,
  organizationAppAccessGranted,
  organizationAppAccessRevoked,
  organizationCalendarUpdated,
  organizationDataDeletionRequested,
  organizationDataExportRequested,
  organizationEmployeeAnonymized,
  organizationEmployeeCreated,
  organizationEmployeeUpdated,
  organizationPermissionsChanged,
  organizationUnitArchived,
  organizationUnitCreated,
  organizationUnitMemberAdded,
  organizationUnitMemberRemoved,
  organizationUnitUpdated,
  organizationUpdated,
} from "./events.js";

export {
  AnonymizeEmployee,
  ClaimDataDeletionResult,
  ClaimedDataDeletion,
  CompleteDataRequest,
  DATA_REQUEST_KINDS,
  DATA_REQUESTS_WRITE_SCOPE,
  DATA_RETENTION_REASONS,
  DataRequest,
  DataRequestKind,
  DataRequestProduct,
  DataRequestStatus,
  DataRetention,
  DataRetentionReason,
  HR_PRODUCT_KEY,
  ListDataRequestsFilter,
} from "./data-requests.js";

export {
  ClaimDataExportResult,
  ClaimedDataExport,
  CompleteDataExportPart,
  CompletedDataExportPart,
  CreateDataExportFile,
  DATA_EXPORT_CORE_PART_NAME,
  DATA_EXPORT_MAX_FILE_BYTES,
  DATA_EXPORT_MAX_FILES_PER_ATTEMPT,
  DATA_EXPORT_STATUSES,
  DataExport,
  DataExportDownload,
  DataExportFile,
  DataExportFileUpload,
  DataExportPart,
  DataExportStatus,
} from "./data-exports.js";

export {
  CreateSupportAccessGrant,
  SUPPORT_ACCESS_DEFAULT_HOURS,
  SUPPORT_ACCESS_KINDS,
  SUPPORT_ACCESS_MAX_HOURS,
  SUPPORT_ACCESS_MIN_HOURS,
  SUPPORT_ACCESS_REASON_MAX_LENGTH,
  SUPPORT_ACCESS_STATUSES,
  SupportAccessEntry,
  SupportAccessGrant,
  SupportAccessKind,
  SupportAccessPerson,
  SupportAccessStatus,
} from "./support-access.js";

export {
  CorrectedInvoice,
  Invoice,
  INVOICE_FILE_MAX_BYTES,
  INVOICE_FILES,
  INVOICE_KINDS,
  INVOICE_MAX_CORRECTED,
  INVOICE_PAYMENT_STATUSES,
  INVOICE_VAT_RATES,
  InvoiceDocument,
  InvoiceFile,
  InvoiceFileDownload,
  InvoiceFiles,
  InvoiceKind,
  InvoiceParty,
  InvoicePaymentStatus,
  INVOICES_READ_SCOPE,
  InvoiceVatLine,
  InvoiceVatRate,
  ProductInvoice,
  UpdateInvoicePayment,
} from "./invoices.js";

export {
  OrganizationUsage,
  ProductUsage,
  ReportUsage,
  USAGE_LIMIT_KEYS,
  USAGE_REPORT_SCOPE,
  USAGE_STATES,
  USAGE_WARNING_RATIO,
  UsageLimitKey,
  usageState,
  UsageState,
  UsageStatus,
} from "./usage.js";

export {
  DEFAULT_ORGANIZATION_TIME_ZONE,
  effectiveWorkSchedule,
  isValidIanaTimeZone,
  MAX_TIME_ZONE_LENGTH,
  TimeZone,
  WORK_SCHEDULE_DAYS,
  WORK_SCHEDULE_FULL_TIME_MINUTES,
  WORK_SCHEDULE_MAX_DAY_MINUTES,
  WorkSchedule,
  WorkScheduleDayMinutes,
  workScheduleEquals,
  workScheduleFte,
  workScheduleWeeklyMinutes,
  type IsoWeekday,
} from "./work-schedule.js";
import { TimeZone, WorkSchedule } from "./work-schedule.js";

export const API_PREFIX = "/core/v1";
/** Klient OAuth Portalu. Portal nie jest produktem, więc nie ma wpisu w `products`. */
export const PORTAL_CLIENT_ID = "monorise-portal";
export const PERMISSIONS_REGISTER_SCOPE = "core:permissions.register";
export const PERMISSIONS_READ_SCOPE = "core:permissions.read";
export const DIRECTORY_READ_SCOPE = "core:directory.read";
export const EVENTS_READ_SCOPE = "core:events.read";
export const EVENTS_PUBLISH_SCOPE = "core:events.publish";
export const AUDIT_WRITE_SCOPE = "core:audit.write";
/** Zatrudnienie i zmiany pracowników z produktu kadrowego (tylko HiraHR, ADR-0106). */
export const EMPLOYEES_SYNC_SCOPE = "core:employees.sync";
/** Nadawanie i odbieranie gotowych ról produktu w zakresie zasobu (RESOURCE) w imieniu osoby (tylko KivoTasks, ADR-0109). */
export const RESOURCE_ROLES_WRITE_SCOPE = "core:resource_roles.write";
export const MAX_PRODUCT_RESOURCE_ROLES_PER_RESOURCE = 50;
export const RESOURCE_ROLE_ID_MAX_LENGTH = 200;
export const MAX_EVENT_FEED_LIMIT = 500;
export const DEFAULT_EVENT_FEED_LIMIT = 100;
export const MAX_PUBLISH_PRODUCT_EVENTS = 50;
export const MAX_PRODUCT_EVENT_DATA_BYTES = 16 * 1024;
export const MAX_PRODUCT_AUDIT_METADATA_BYTES = 4 * 1024;
export const PRODUCT_AUDIT_ACTION_MAX_LENGTH = 100;
export const MAX_PERMISSION_MANIFEST_ENTRIES = 500;
export const MAX_ROLE_TEMPLATE_ENTRIES = 100;
export const MAX_ROLE_PERMISSIONS = 200;
export const MAX_DIRECTORY_FILTER_IDS = 100;
export const INVITATION_TTL_DAYS = 7;
export const INVITATION_TTL_MS = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_REPLAYED_HEADER = "Idempotency-Replayed";
export const IDEMPOTENCY_KEY_MAX_LENGTH = 255;
export const IDEMPOTENCY_KEY_TTL_HOURS = 24;
export const IDEMPOTENCY_KEY_TTL_MS = IDEMPOTENCY_KEY_TTL_HOURS * 60 * 60 * 1000;
/** Drukowalne znaki ASCII (0x20–0x7E), bez wiodących/końcowych spacji ani samych spacji. */
export const IDEMPOTENCY_KEY_REGEX = /^[!-~]([ -~]*[!-~])?$/;

/** Klucz powtórzenia z nagłówka `Idempotency-Key` (1–255 drukowalnych znaków ASCII). */
export const IdempotencyKeyHeader = z
  .string()
  .min(1, "Nagłówek Idempotency-Key nie może być pusty")
  .max(
    IDEMPOTENCY_KEY_MAX_LENGTH,
    `Nagłówek Idempotency-Key może mieć co najwyżej ${IDEMPOTENCY_KEY_MAX_LENGTH} znaków`,
  )
  .regex(IDEMPOTENCY_KEY_REGEX, "Nagłówek Idempotency-Key może zawierać wyłącznie drukowalne znaki ASCII");
export type IdempotencyKeyHeader = z.infer<typeof IdempotencyKeyHeader>;

// ── Odpowiedzi i błędy ──────────────────────────────────────────────────────────────────────────

export const ERROR_CODES = [
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  "NOT_FOUND",
  "VALIDATION_FAILED",
  "RATE_LIMITED",
  "CONFLICT",
  "EMAIL_DOMAIN_NOT_ALLOWED",
  "ORGANIZATION_EXISTS",
  "ORGANIZATION_NOT_ACTIVE",
  "ACCOUNT_DEACTIVATED",
  "APP_ACCESS_REQUIRED",
  "INTERNAL_ERROR",
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ApiErrorDetail = z.object({
  field: z.string().optional(),
  message: z.string(),
});
export type ApiErrorDetail = z.infer<typeof ApiErrorDetail>;

export const ApiErrorBody = z.object({
  code: ErrorCode,
  message: z.string(),
  details: z.array(ApiErrorDetail),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

export const ApiMeta = z.object({
  requestId: z.string(),
});
export type ApiMeta = z.infer<typeof ApiMeta>;

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;

export const PageLimit = z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT);
export const PageCursor = z.string().min(1).max(256);

export const PageQuery = z.object({
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type PageQuery = z.infer<typeof PageQuery>;

export const ApiListMeta = ApiMeta.extend({
  nextCursor: z.string().nullable(),
});
export type ApiListMeta = z.infer<typeof ApiListMeta>;

/** Koperta udanej odpowiedzi Core API: `{ data, meta, error: null }` (ADR-0044). */
export function apiSuccessSchema<T extends z.ZodType>(data: T) {
  return z.object({
    data,
    meta: ApiMeta,
    error: z.null(),
  });
}

/** Koperta udanej odpowiedzi listy Core API ze stronicowaniem kursorowym (`meta.nextCursor`). */
export function apiListSuccessSchema<T extends z.ZodType>(data: T) {
  return z.object({
    data,
    meta: ApiListMeta,
    error: z.null(),
  });
}

/** Koperta odpowiedzi błędu Core API: `{ data: null, meta, error }` (ADR-0044). */
export function apiErrorSchema<T extends z.ZodType = typeof ApiErrorBody>(error?: T) {
  return z.object({
    data: z.null(),
    meta: ApiMeta,
    error: (error ?? ApiErrorBody) as T,
  });
}

export const ApiErrorResponse = apiErrorSchema();
export type ApiErrorResponse = z.infer<typeof ApiErrorResponse>;

export interface ApiResponse<T> {
  data: T | null;
  meta: { requestId?: string; [key: string]: unknown };
  error: ApiErrorBody | null;
}

export interface ApiListResponse<T> {
  data: T[];
  meta: { requestId: string; nextCursor: string | null };
  error: null;
}

export const Health = z.object({
  status: z.literal("ok"),
});
export type Health = z.infer<typeof Health>;

// ── Token dostępu (ADR-0023) ────────────────────────────────────────────────────────────────────

/** Pola tokenu ustalane przez Core; uprawnień w tokenie nie ma (pobiera się je z Core). */
export const AccessTokenClaims = z.object({
  iss: z.string(),
  sub: z.uuid(),
  aud: z.union([z.string(), z.array(z.string())]),
  org_id: z.uuid(),
  employee_id: z.uuid(),
  sid: z.string().optional(),
  amr: z.array(z.string()).default([]),
  /** Sesja przeszła drugi składnik: kod z aplikacji, kod zapasowy albo klucz dostępu (ADR-0117). */
  mfa: z.boolean().default(false),
  /** Aplikacja, dla której Core wydał token, np. `kivotasks-mobile` (ADR-0124). */
  azp: z.string().min(1).optional(),
  authz_rev: z.number().int().nonnegative(),
  iat: z.number(),
  exp: z.number(),
});
export type AccessTokenClaims = z.infer<typeof AccessTokenClaims>;

/**
 * Pola tokenu wsparcia: operator Monorise ogląda jedną aplikację firmy za zgodą Ownera (ADR-0119). Nie ma
 * `employee_id`, więc Core API takiego tokenu nie przyjmuje, a produkt musi go obsłużyć osobno.
 */
export const SupportTokenClaims = z.object({
  /** Identyfikator wejścia operatora, a nie konta w firmie. */
  sub: z.uuid(),
  org_id: z.uuid(),
  support_grant_id: z.uuid(),
  /** Koniec zgody (sekundy od 1970, jak `exp`); produkt kończy sesję najpóźniej wtedy. */
  support_exp: z.number().int().positive(),
  /** Operator, który działa (RFC 8693). */
  act: z.object({ sub: z.uuid() }),
  mfa: z.literal(true),
  /** Osoba wsparcia nie ma ról, więc wersja uprawnień jest stała. */
  authz_rev: z.literal(0),
});
export type SupportTokenClaims = z.infer<typeof SupportTokenClaims>;

/**
 * Pola tokenu maszynowego (OAuth 2.1 `client_credentials`) wydawanego poufnym klientom produktów.
 * Taki token nie należy do żadnego użytkownika ani firmy, więc nigdy nie ma `org_id`.
 */
export const MachineTokenClaims = z.object({
  iss: z.string(),
  sub: z.string().min(1).optional(),
  aud: z.union([z.string(), z.array(z.string())]),
  client_id: z.string().min(1),
  scope: z.string().default(""),
  org_id: z.never().optional(),
  iat: z.number(),
  exp: z.number(),
});
export type MachineTokenClaims = z.infer<typeof MachineTokenClaims>;

// ── Firmy ───────────────────────────────────────────────────────────────────────────────────────

export const MAX_ORGANIZATION_DOMAINS = 20;

export const OrganizationStatus = z.enum(["PENDING_VERIFICATION", "ACTIVE", "SUSPENDED", "OFFBOARDING", "DELETED"]);
export type OrganizationStatus = z.infer<typeof OrganizationStatus>;

export const DomainStatus = z.enum(["PENDING", "VERIFIED", "FAILED", "REVOKED"]);
export type DomainStatus = z.infer<typeof DomainStatus>;

/** Nazwa domeny e-mail firmy (małe litery, co najmniej jedna kropka, TLD z liter). */
export const DOMAIN_NAME_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const DomainName = z
  .string()
  .trim()
  .toLowerCase()
  .min(4, "Nazwa domeny jest za krótka")
  .max(253, "Nazwa domeny jest za długa")
  .regex(DOMAIN_NAME_REGEX, "Podaj poprawną nazwę domeny");
export type DomainName = z.infer<typeof DomainName>;

export const OrganizationDomain = z.object({
  id: z.uuid(),
  domain: z.string(),
  status: DomainStatus,
  isPrimary: z.boolean(),
  verifiedAt: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  verificationTxtName: z.string().nullable(),
  verificationTxtValue: z.string().nullable(),
});
export type OrganizationDomain = z.infer<typeof OrganizationDomain>;

export const Organization = z.object({
  id: z.uuid(),
  name: z.string(),
  status: OrganizationStatus,
  timeZone: TimeZone,
  defaultWorkSchedule: WorkSchedule.nullable(),
  /** Firma wymaga drugiego składnika logowania od wszystkich (ADR-0117); zmienia go tylko Owner. */
  mfaRequiredForAll: z.boolean(),
  /** Po końcu umowy (`OFFBOARDING`): kiedy usuniemy dane firmy. Do tego czasu Owner może pobrać ich komplet (ADR-0120). */
  deletionScheduledAt: z.iso.datetime().nullable(),
  domains: z.array(OrganizationDomain),
  createdAt: z.string(),
});
export type Organization = z.infer<typeof Organization>;

export const UpdateOrganization = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    timeZone: TimeZone.optional(),
    defaultWorkSchedule: WorkSchedule.nullable().optional(),
  })
  .strict()
  .refine((data) => data.name !== undefined || data.timeZone !== undefined || data.defaultWorkSchedule !== undefined, {
    message: "Podaj co najmniej jedno pole do zmiany",
  });
export type UpdateOrganization = z.infer<typeof UpdateOrganization>;

export const CreateOrganizationDomain = z
  .object({
    domain: DomainName,
  })
  .strict();
export type CreateOrganizationDomain = z.infer<typeof CreateOrganizationDomain>;

export const VerifyOrganizationDomain = z
  .object({
    trustLocally: z.boolean().optional(),
  })
  .strict();
export type VerifyOrganizationDomain = z.infer<typeof VerifyOrganizationDomain>;

export const OrganizationOwner = z.object({
  ownerAccountId: z.uuid(),
});
export type OrganizationOwner = z.infer<typeof OrganizationOwner>;

export const TransferOrganizationOwner = z.object({
  accountId: z.uuid(),
});
export type TransferOrganizationOwner = z.infer<typeof TransferOrganizationOwner>;

/** Przełącznik „Wymagaj MFA od wszystkich” (ADR-0117). */
export const SetOrganizationMfaRequirement = z
  .object({
    requiredForAll: z.boolean().describe("`true`: każda osoba w firmie musi mieć drugi składnik logowania."),
  })
  .strict();
export type SetOrganizationMfaRequirement = z.infer<typeof SetOrganizationMfaRequirement>;

export const EmployeeStatus = z.enum(["ACTIVE", "FORMER", "ANONYMIZED"]);
export type EmployeeStatus = z.infer<typeof EmployeeStatus>;

export const AccountStatus = z.enum(["INVITED", "ACTIVE", "DEACTIVATED"]);
export type AccountStatus = z.infer<typeof AccountStatus>;

/** Stan drugiego składnika logowania konta pracownika (ADR-0117). */
export const EmployeeMfa = z.object({
  /** Konto ma aplikację z kodami albo klucz dostępu. */
  enabled: z.boolean(),
  /** Konto musi mieć MFA: Owner, wymóg firmy albo rola z uprawnieniem wymagającym MFA. */
  required: z.boolean(),
});
export type EmployeeMfa = z.infer<typeof EmployeeMfa>;

export const Employee = z.object({
  id: z.uuid(),
  accountId: z.uuid().nullable(),
  /** Stan konta logowania (zaproszone, aktywne, dezaktywowane); `null`, gdy pracownik nie ma konta. */
  accountStatus: AccountStatus.nullable(),
  firstName: z.string(),
  lastName: z.string(),
  workEmail: z.string().nullable(),
  jobTitle: z.string().nullable(),
  workSchedule: WorkSchedule.nullable(),
  status: EmployeeStatus,
  /**
   * Stan MFA (ADR-0117): na liście pracowników i po resecie MFA, tylko dla osób, które mogą zarządzać tym
   * pracownikiem (Owner albo `core.employees.manage` w jego zakresie). `null`, gdy pracownik nie ma konta
   * albo wywołujący nie może nim zarządzać.
   */
  mfa: EmployeeMfa.nullable().optional(),
});
export type Employee = z.infer<typeof Employee>;

export const CreateEmployee = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  workEmail: z.email().max(254).optional(),
  jobTitle: z.string().trim().min(1).max(120).optional(),
});
export type CreateEmployee = z.infer<typeof CreateEmployee>;

export const UpdateEmployee = z
  .object({
    firstName: z.string().trim().min(1).max(80).optional(),
    lastName: z.string().trim().min(1).max(80).optional(),
    workEmail: z.email().max(254).nullable().optional(),
    jobTitle: z.string().trim().min(1).max(120).nullable().optional(),
    workSchedule: WorkSchedule.nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.firstName !== undefined ||
      data.lastName !== undefined ||
      data.workEmail !== undefined ||
      data.jobTitle !== undefined ||
      data.workSchedule !== undefined,
    {
      message: "Podaj co najmniej jedno pole do zmiany",
    },
  );
export type UpdateEmployee = z.infer<typeof UpdateEmployee>;

/** Zatrudnienie z produktu kadrowego (`core:employees.sync`, ADR-0106): pracownik bez konta. */
export const HrCreateEmployee = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    workEmail: z.email().max(254).optional(),
    jobTitle: z.string().trim().min(1).max(120).nullable().optional(),
    workSchedule: WorkSchedule.nullable().optional(),
  })
  .strict();
export type HrCreateEmployee = z.infer<typeof HrCreateEmployee>;

/** Zmiana pracownika z produktu kadrowego (`core:employees.sync`, ADR-0106); koniec umowy to `status: FORMER`. */
export const HrUpdateEmployee = z
  .object({
    firstName: z.string().trim().min(1).max(80).optional(),
    lastName: z.string().trim().min(1).max(80).optional(),
    jobTitle: z.string().trim().min(1).max(120).nullable().optional(),
    workSchedule: WorkSchedule.nullable().optional(),
    status: z.enum(["ACTIVE", "FORMER"]).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.firstName !== undefined ||
      data.lastName !== undefined ||
      data.jobTitle !== undefined ||
      data.workSchedule !== undefined ||
      data.status !== undefined,
    { message: "Podaj co najmniej jedno pole do zmiany" },
  );
export type HrUpdateEmployee = z.infer<typeof HrUpdateEmployee>;

/** Kim jestem: konto, pracownik (z efektywnym harmonogramem pracy) i firma z tokenu. */
export const Me = z.object({
  account: z.object({
    id: z.uuid(),
    email: z.string(),
    status: AccountStatus,
    isOwner: z.boolean(),
  }),
  employee: Employee.extend({
    effectiveWorkSchedule: WorkSchedule.nullable(),
  }),
  organization: Organization.pick({
    id: true,
    name: true,
    status: true,
    timeZone: true,
    defaultWorkSchedule: true,
  }),
  /**
   * Aplikacje do przełącznika aplikacji (ADR-0118): `products` to klucze produktów z aktywnym dostępem
   * (Owner: wszystkie produkty firmy z aktywnym `Entitlement`), `portal` — czy osoba może otworzyć Portal
   * (Owner albo choć jedno uprawnienie `core.*`).
   */
  apps: z.object({
    products: z.array(z.string()),
    portal: z.boolean(),
  }),
});
export type Me = z.infer<typeof Me>;

// ── Struktura firmy (ADR-0032) ──────────────────────────────────────────────────────────────────

export const UnitType = z.enum(["BRANCH", "DEPARTMENT", "TEAM"]);
export type UnitType = z.infer<typeof UnitType>;

export const UnitStatus = z.enum(["ACTIVE", "ARCHIVED"]);
export type UnitStatus = z.infer<typeof UnitStatus>;

export const Unit = z.object({
  id: z.uuid(),
  parentId: z.uuid().nullable(),
  name: z.string(),
  type: UnitType,
  status: UnitStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Unit = z.infer<typeof Unit>;

export const CreateUnit = z.object({
  name: z.string().trim().min(1).max(120),
  type: UnitType,
  parentId: z.uuid().nullable().optional(),
});
export type CreateUnit = z.infer<typeof CreateUnit>;

export const UpdateUnit = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    parentId: z.uuid().nullable().optional(),
    status: UnitStatus.optional(),
  })
  .refine((data) => data.name !== undefined || data.parentId !== undefined || data.status !== undefined, {
    message: "Podaj co najmniej jedno pole do zmiany",
  });
export type UpdateUnit = z.infer<typeof UpdateUnit>;

export const UnitMembershipRole = z.enum(["MEMBER", "LEADER"]);
export type UnitMembershipRole = z.infer<typeof UnitMembershipRole>;

export const UnitMember = z.object({
  unitId: z.uuid(),
  employeeId: z.uuid(),
  role: UnitMembershipRole,
  joinedAt: z.string(),
  employee: Employee,
});
export type UnitMember = z.infer<typeof UnitMember>;

export const PutUnitMember = z.object({
  role: UnitMembershipRole,
});
export type PutUnitMember = z.infer<typeof PutUnitMember>;

// ── Rejestr uprawnień produktów (ADR-0036) ──────────────────────────────────────────────────────

export const ProductKey = productNameSchema;
export type ProductKey = z.infer<typeof ProductKey>;

export const PermissionManifestEntry = permissionManifestEntrySchema.extend({
  mfa: z
    .boolean()
    .optional()
    .describe("Osoba z tym uprawnieniem (w dowolnym zakresie) musi mieć MFA (ADR-0117). Domyślnie `false`."),
  support: z
    .boolean()
    .optional()
    .describe(
      "Operator Monorise dostaje to uprawnienie w trybie wsparcia (ADR-0119). Tylko odczyt danych, które nie są " +
        "wrażliwe, więc nie łączy się z `mfa`. Domyślnie `false`.",
    ),
});
export type PermissionManifestEntry = z.infer<typeof PermissionManifestEntry>;

export const RegisterPermissionsRequest = z
  .array(PermissionManifestEntry)
  .min(1, "Permission manifest must contain at least one entry")
  .max(
    MAX_PERMISSION_MANIFEST_ENTRIES,
    `Manifest uprawnień może zawierać co najwyżej ${MAX_PERMISSION_MANIFEST_ENTRIES} pozycji`,
  )
  .superRefine((entries, ctx) => {
    if (entries.length === 0) return;
    entries.forEach(({ key, mfa, support }, index) => {
      if (!mfa || !support) return;
      const message = `Uprawnienie "${key}" nie może mieć naraz oznaczeń mfa i support`;
      ctx.addIssue({ code: "custom", path: [index, "support"], message });
    });
    // Te same reguły co manifest z `@monorise-team/permissions`: unikalne klucze i jeden prefiks produktu
    const base = permissionManifestSchema.safeParse(entries.map(({ key, description }) => ({ key, description })));
    if (base.success) return;
    for (const issue of base.error.issues) {
      ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }
  });
export type RegisterPermissionsRequest = z.infer<typeof RegisterPermissionsRequest>;

export const RegisterPermissionsResult = z.object({
  added: z.array(z.string()),
  updated: z.array(z.string()),
  deprecated: z.array(z.string()),
  restored: z.array(z.string()),
  unchanged: z.number().int().nonnegative(),
});
export type RegisterPermissionsResult = z.infer<typeof RegisterPermissionsResult>;

export const Permission = z.object({
  key: permissionKeySchema,
  product: z.string().nullable(),
  description: z.string(),
  deprecated: z.boolean(),
});
export type Permission = z.infer<typeof Permission>;

// ── Role, gotowe szablony i przypisania ról (ADR-0033, ADR-0034, ADR-0035) ──────────────────────

export const ROLE_TEMPLATE_KEY_REGEX = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/;
export const RoleTemplateKey = z.string().regex(ROLE_TEMPLATE_KEY_REGEX, "Nieprawidłowy klucz szablonu roli");
export type RoleTemplateKey = z.infer<typeof RoleTemplateKey>;

const UniqueRolePermissionKeys = z
  .array(permissionKeySchema)
  .min(1, "Rola musi zawierać co najmniej jedno uprawnienie")
  .max(MAX_ROLE_PERMISSIONS, `Rola może zawierać co najwyżej ${MAX_ROLE_PERMISSIONS} uprawnień`)
  .superRefine((keys, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: [i],
          message: `Zduplikowany klucz uprawnienia: "${key}"`,
        });
      } else {
        seen.add(key);
      }
    }
  });

export const RoleTemplateManifestEntry = z.object({
  key: RoleTemplateKey,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(500).nullable().optional(),
  permissions: UniqueRolePermissionKeys,
});
export type RoleTemplateManifestEntry = z.infer<typeof RoleTemplateManifestEntry>;

export const RegisterRoleTemplatesRequest = z
  .array(RoleTemplateManifestEntry)
  .max(
    MAX_ROLE_TEMPLATE_ENTRIES,
    `Manifest szablonów ról może zawierać co najwyżej ${MAX_ROLE_TEMPLATE_ENTRIES} pozycji`,
  )
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      if (seen.has(entry.key)) {
        ctx.addIssue({
          code: "custom",
          path: [i, "key"],
          message: `Zduplikowany klucz szablonu roli: "${entry.key}"`,
        });
      } else {
        seen.add(entry.key);
      }
    }
  });
export type RegisterRoleTemplatesRequest = z.infer<typeof RegisterRoleTemplatesRequest>;

export const RegisterRoleTemplatesResult = z.object({
  added: z.array(z.string()),
  updated: z.array(z.string()),
  archived: z.array(z.string()),
  restored: z.array(z.string()),
  unchanged: z.number().int().nonnegative(),
});
export type RegisterRoleTemplatesResult = z.infer<typeof RegisterRoleTemplatesResult>;

export const Role = z.object({
  id: z.uuid(),
  key: z.string().nullable(),
  product: z.string().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  isTemplate: z.boolean(),
  copiedFromRoleId: z.uuid().nullable(),
  archivedAt: z.string().nullable(),
  permissions: z.array(permissionKeySchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Role = z.infer<typeof Role>;

export const CreateRoleFromScratch = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(500).nullable().optional(),
    product: ProductKey.nullable(),
    permissions: UniqueRolePermissionKeys,
  })
  .strict();
export type CreateRoleFromScratch = z.infer<typeof CreateRoleFromScratch>;

export const CopyRole = z
  .object({
    copyFromRoleId: z.uuid(),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().min(1).max(500).nullable().optional(),
  })
  .strict();
export type CopyRole = z.infer<typeof CopyRole>;

export const CreateRole = z.union([CreateRoleFromScratch, CopyRole]);
export type CreateRole = z.infer<typeof CreateRole>;

export const UpdateRole = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().min(1).max(500).nullable().optional(),
    permissions: UniqueRolePermissionKeys.optional(),
  })
  .refine((data) => data.name !== undefined || data.description !== undefined || data.permissions !== undefined, {
    message: "Podaj co najmniej jedno pole do zmiany",
  });
export type UpdateRole = z.infer<typeof UpdateRole>;

export const ScopeType = z.enum(["ORGANIZATION", "UNIT", "RESOURCE"]);
export type ScopeType = z.infer<typeof ScopeType>;

export const RoleAssignment = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  roleId: z.uuid(),
  scopeType: ScopeType,
  scopeId: z.string().nullable(),
  validFrom: z.string().nullable(),
  validUntil: z.string().nullable(),
  grantedByAccountId: z.uuid(),
  createdAt: z.string(),
});
export type RoleAssignment = z.infer<typeof RoleAssignment>;

export const IsoDatetime = z.iso.datetime({ offset: true });

export const CreateRoleAssignment = z
  .object({
    accountId: z.uuid(),
    roleId: z.uuid(),
    scopeType: ScopeType,
    scopeId: z.string().trim().min(1).max(256).nullable().optional(),
    validFrom: IsoDatetime.nullable().optional(),
    validUntil: IsoDatetime.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.scopeType === "ORGANIZATION") {
      if (data.scopeId !== undefined && data.scopeId !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["scopeId"],
          message: "Zakres ORGANIZATION nie przyjmuje scopeId",
        });
      }
    } else if (!data.scopeId) {
      ctx.addIssue({
        code: "custom",
        path: ["scopeId"],
        message: `Zakres ${data.scopeType} wymaga podania scopeId`,
      });
    } else if (data.scopeType === "UNIT" && !z.uuid().safeParse(data.scopeId).success) {
      ctx.addIssue({
        code: "custom",
        path: ["scopeId"],
        message: "Dla zakresu UNIT pole scopeId musi być poprawnym identyfikatorem UUID",
      });
    }

    if (data.validFrom && data.validUntil && Date.parse(data.validUntil) <= Date.parse(data.validFrom)) {
      ctx.addIssue({
        code: "custom",
        path: ["validUntil"],
        message: "Data validUntil musi być późniejsza niż validFrom",
      });
    }
  });
export type CreateRoleAssignment = z.infer<typeof CreateRoleAssignment>;

/** Wzorzec identyfikatora zasobu produktu w zakresie `RESOURCE` (np. `project:01a2...`, ADR-0109). */
export const RESOURCE_ROLE_ID_REGEX = /^[a-z][a-z0-9_]{0,39}:[A-Za-z0-9._-]{1,159}$/;

/** Identyfikator zasobu produktu dla przypisania roli w zakresie `RESOURCE` (np. `project:01a2...`). */
export const ResourceRoleId = z
  .string()
  .max(RESOURCE_ROLE_ID_MAX_LENGTH, `Identyfikator zasobu może mieć co najwyżej ${RESOURCE_ROLE_ID_MAX_LENGTH} znaków`)
  .regex(RESOURCE_ROLE_ID_REGEX, "Nieprawidłowy format identyfikatora zasobu (wymagany format <typ>:<id>)");
export type ResourceRoleId = z.infer<typeof ResourceRoleId>;

/** Żądanie nadania gotowej roli produktu w zakresie zasobu (`RESOURCE`) w imieniu osoby (ADR-0109). */
export const CreateProductResourceRole = z
  .object({
    accountId: z.uuid(),
    roleKey: z.string().trim().min(1).max(120),
    resourceId: ResourceRoleId,
    validUntil: IsoDatetime.optional(),
    actorAccountId: z.uuid(),
  })
  .strict();
export type CreateProductResourceRole = z.infer<typeof CreateProductResourceRole>;

/** Parametry zapytania listy przypisań gotowych ról produktu dla wskazanego zasobu (ADR-0109). */
export const ListProductResourceRolesQuery = z.object({
  resourceId: ResourceRoleId,
});
export type ListProductResourceRolesQuery = z.infer<typeof ListProductResourceRolesQuery>;

/** Parametry zapytania odebrania pojedynczego przypisania roli produktu na zasobie (ADR-0109). */
export const DeleteProductResourceRoleQuery = z.object({
  actorAccountId: z.uuid(),
});
export type DeleteProductResourceRoleQuery = z.infer<typeof DeleteProductResourceRoleQuery>;

/** Parametry zapytania odebrania wszystkich przypisań gotowych ról produktu na zasobie (ADR-0109). */
export const DeleteProductResourceRolesQuery = z.object({
  resourceId: ResourceRoleId,
  actorAccountId: z.uuid(),
});
export type DeleteProductResourceRolesQuery = z.infer<typeof DeleteProductResourceRolesQuery>;

/** Przypisanie gotowej roli produktu w zakresie zasobu (`RESOURCE`, ADR-0109). */
export const ProductResourceRole = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  roleKey: z.string(),
  resourceId: ResourceRoleId,
  validUntil: z.string().nullable(),
  grantedByAccountId: z.uuid(),
  createdAt: z.string(),
});
export type ProductResourceRole = z.infer<typeof ProductResourceRole>;

// ── Dostęp do produktów, aplikacji i migawka uprawnień (ADR-0035, ADR-0036, ADR-0051) ──────────

export const EntitlementSourceType = z.enum(["CONTRACT", "SUBSCRIPTION", "TRIAL", "MANUAL", "OFFER", "PACKAGE"]);
export type EntitlementSourceType = z.infer<typeof EntitlementSourceType>;

export const EntitlementStatus = z.enum(["ACTIVE", "SUSPENDED", "ENDED"]);
export type EntitlementStatus = z.infer<typeof EntitlementStatus>;

export const EntitlementSuspendedReason = z.enum(["OVERDUE"]);
export type EntitlementSuspendedReason = z.infer<typeof EntitlementSuspendedReason>;

export const Entitlement = z.object({
  id: z.uuid(),
  product: ProductKey,
  planId: z.uuid().nullable(),
  sourceType: EntitlementSourceType,
  status: EntitlementStatus,
  isActive: z.boolean(),
  startsAt: z.string(),
  endsAt: z.string().nullable(),
  suspendedReason: EntitlementSuspendedReason.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Entitlement = z.infer<typeof Entitlement>;

export const AppAccessStatus = z.enum(["ACTIVE", "REVOKED"]);
export type AppAccessStatus = z.infer<typeof AppAccessStatus>;

export const AppAccess = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  product: ProductKey,
  status: AppAccessStatus,
  grantedByAccountId: z.uuid(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
});
export type AppAccess = z.infer<typeof AppAccess>;

export const CreateAppAccess = z.object({
  accountId: z.uuid(),
  product: ProductKey,
});
export type CreateAppAccess = z.infer<typeof CreateAppAccess>;

export const GrantScope = grantScopeSchema;
export type GrantScope = z.infer<typeof GrantScope>;

export const PermissionGrant = permissionGrantSchema;
export type PermissionGrant = z.infer<typeof PermissionGrant>;

export const SnapshotUnit = snapshotUnitSchema;
export type SnapshotUnit = z.infer<typeof SnapshotUnit>;

export const PermissionSnapshot = permissionSnapshotSchema;
export type PermissionSnapshot = z.infer<typeof PermissionSnapshot>;

/** Jednostka firmy w katalogu dla serwera produktu: bez dat i bez osób. */
export const DirectoryUnit = Unit.pick({ id: true, parentId: true, name: true, type: true, status: true });
export type DirectoryUnit = z.infer<typeof DirectoryUnit>;

export const DirectoryUnitMember = z.object({
  unitId: z.uuid(),
  employeeId: z.uuid(),
  accountId: z.uuid().nullable(),
  role: UnitMembershipRole,
  workSchedule: WorkSchedule.nullable(),
  effectiveWorkSchedule: WorkSchedule.nullable(),
});
export type DirectoryUnitMember = z.infer<typeof DirectoryUnitMember>;

export const DirectoryEmployee = z.object({
  id: z.uuid(),
  accountId: z.uuid().nullable(),
  firstName: z.string(),
  lastName: z.string(),
  status: EmployeeStatus,
  workSchedule: WorkSchedule.nullable(),
  effectiveWorkSchedule: WorkSchedule.nullable(),
});
export type DirectoryEmployee = z.infer<typeof DirectoryEmployee>;

/** Podstawowe dane firmy udostępniane serwerom produktów przez katalog (`core:directory.read`). */
export const DirectoryOrganization = Organization.pick({
  id: true,
  name: true,
  status: true,
  timeZone: true,
  defaultWorkSchedule: true,
});
export type DirectoryOrganization = z.infer<typeof DirectoryOrganization>;

// ── Zaproszenia pracowników (ADR-0021) ──────────────────────────────────────────────────────────

export const InvitationStatus = z.enum(["PENDING", "ACCEPTED", "EXPIRED", "REVOKED"]);
export type InvitationStatus = z.infer<typeof InvitationStatus>;

export const MailDeliveryStatus = z.enum(["PENDING", "SENT", "FAILED", "CANCELLED"]);
export type MailDeliveryStatus = z.infer<typeof MailDeliveryStatus>;

/** Stan wysyłki wiadomości e-mail z kolejki `mail_outbox` (bez wewnętrznych szczegółów błędu SMTP). */
export const InvitationDelivery = z.object({
  status: MailDeliveryStatus.nullable(),
  attempts: z.number().int().nonnegative(),
  lastAttemptAt: z.string().nullable(),
  sentAt: z.string().nullable(),
});
export type InvitationDelivery = z.infer<typeof InvitationDelivery>;

export const Invitation = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  employeeId: z.uuid(),
  email: z.string(),
  status: InvitationStatus,
  expiresAt: z.string(),
  invitedByAccountId: z.uuid().nullable(),
  acceptedAt: z.string().nullable(),
  delivery: InvitationDelivery,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Invitation = z.infer<typeof Invitation>;

/** Rola nadawana razem z zaproszeniem (ADR-0118): gotowa albo firmowa, w zakresie całej firmy albo jednostki. */
export const InvitationRoleAssignment = z
  .object({
    roleId: z.uuid(),
    scopeType: z.enum(["ORGANIZATION", "UNIT"]),
    scopeId: z.uuid().nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.scopeType === "ORGANIZATION" && data.scopeId !== undefined && data.scopeId !== null) {
      ctx.addIssue({ code: "custom", path: ["scopeId"], message: "Zakres ORGANIZATION nie przyjmuje scopeId" });
    }
    if (data.scopeType === "UNIT" && !data.scopeId) {
      ctx.addIssue({ code: "custom", path: ["scopeId"], message: "Zakres UNIT wymaga podania scopeId" });
    }
  });
export type InvitationRoleAssignment = z.infer<typeof InvitationRoleAssignment>;

export const CreateInvitation = z
  .object({
    email: z.email().max(254),
    firstName: z.string().trim().min(1).max(80).optional(),
    lastName: z.string().trim().min(1).max(80).optional(),
    employeeId: z.uuid().optional(),
    /** Jednostki, do których osoba od razu należy (rola członka), np. „Magazyn” (ADR-0118). */
    unitIds: z.array(z.uuid()).max(20).optional(),
    /** Wymiar pracy inny niż domyślny w firmie; `null` zostawia domyślny (ADR-0107, ADR-0118). */
    workSchedule: WorkSchedule.nullable().optional(),
    /** Klucze produktów, do których konto dostaje dostęp już jako `INVITED` (ADR-0118). */
    apps: z.array(ProductKey).max(20).optional(),
    /** Role nadawane od razu, np. „Pracownik” w TimoTime w zakresie działu (ADR-0118). */
    roleAssignments: z.array(InvitationRoleAssignment).max(50).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.employeeId) {
      if (!data.firstName) {
        ctx.addIssue({
          code: "custom",
          path: ["firstName"],
          message: "Imię jest wymagane, gdy nie podano employeeId",
        });
      }
      if (!data.lastName) {
        ctx.addIssue({
          code: "custom",
          path: ["lastName"],
          message: "Nazwisko jest wymagane, gdy nie podano employeeId",
        });
      }
    }
  });
export type CreateInvitation = z.infer<typeof CreateInvitation>;

export const AcceptInvitationRequest = z.object({
  token: z.string().trim().min(1).max(256),
  password: z.string().min(12).max(128),
});
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequest>;

// ── Samorejestracja firmy (ADR-0021) ────────────────────────────────────────────────────────────

export const SignUpRequest = z.object({
  organizationName: z.string().trim().min(2).max(120),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.email().max(254),
  password: z.string().min(12).max(128),
});
export type SignUpRequest = z.infer<typeof SignUpRequest>;

// ── Domeny e-mail ───────────────────────────────────────────────────────────────────────────────

/**
 * Darmowe domeny pocztowe nie zakładają firm i do nich nie należą (ADR-0019). Lista jest w Core;
 * uzupełniamy ją, gdy pojawi się nowa popularna skrzynka.
 */
export const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "tuta.com",
  "tutanota.com",
  "gmx.com",
  "gmx.net",
  "zoho.com",
  "wp.pl",
  "o2.pl",
  "onet.pl",
  "onet.eu",
  "op.pl",
  "poczta.onet.pl",
  "interia.pl",
  "interia.eu",
  "poczta.fm",
  "tlen.pl",
  "gazeta.pl",
  "vp.pl",
  "spoko.pl",
  "go2.pl",
  "buziaczek.pl",
  "autograf.pl",
  "int.pl",
]);

/** Adres w postaci do porównań: małe litery, bez spacji (ADR-0018). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Domena adresu e-mail w małych literach. */
export function emailDomain(email: string): string {
  const at = email.lastIndexOf("@");
  return at === -1 ? "" : normalizeEmail(email.slice(at + 1));
}

export function isFreeEmailDomain(domain: string): boolean {
  const normalized = domain.trim().toLowerCase();
  if (!normalized) return false;
  if (FREE_EMAIL_DOMAINS.has(normalized)) return true;
  for (const free of FREE_EMAIL_DOMAINS) {
    if (normalized.endsWith(`.${free}`)) return true;
  }
  return false;
}

/** Rekord DNS TXT potwierdzający domenę firmy: `_monorise-verification.<domena>` = `monorise-verification=<kod>`. */
export const DOMAIN_TXT_PREFIX = "monorise-verification=";
export function domainVerificationHost(domain: string): string {
  return `_monorise-verification.${domain}`;
}

// ── Kanał zdarzeń dla produktów (MonoriseCore#53, ADR-0100, ADR-0105) ───────────────────────────────

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function jsonUtf8ByteLength(value: unknown): number | null {
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== "string") return null;
    return utf8ByteLength(serialized);
  } catch {
    return null;
  }
}

/** Źródło zdarzenia w kanale: `core` albo klucz produktu (np. `hirahr`, `timotime`). */
export const EVENT_SOURCE_REGEX = /^[a-z][a-z0-9-]{1,49}$/;
export const EventSource = z.string().regex(EVENT_SOURCE_REGEX, "Nieprawidłowe źródło zdarzenia");
export type EventSource = z.infer<typeof EventSource>;

/** Numer zdarzenia w kanale: dodatnia liczba 64-bitowa zapisana dziesiętnie (bez zer wiodących). */
export const EventSequence = z.string().regex(/^[1-9][0-9]{0,18}$/);

/** Kursor kanału: numer ostatnio przetworzonego zdarzenia (wyłącznie) albo `0` = od początku. */
export const EventFeedPosition = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);

export const ProductEventsQuery = z.object({
  cursor: EventFeedPosition.optional(),
  limit: z.coerce.number().int().min(1).max(MAX_EVENT_FEED_LIMIT).default(DEFAULT_EVENT_FEED_LIMIT),
});
export type ProductEventsQuery = z.infer<typeof ProductEventsQuery>;

/** Zdarzenie w kanale produktu: koperta z `@monorise-team/events` plus numer `sequence`. */
export const ProductEvent = z.object({
  sequence: EventSequence,
  id: z.uuid(),
  type: z.string(),
  version: z.number().int().min(1),
  source: EventSource,
  organizationId: z.uuid(),
  resourceType: z.string(),
  resourceId: z.string(),
  resourceVersion: z.number().int().min(0),
  occurredAt: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export type ProductEvent = z.infer<typeof ProductEvent>;

/** Wzorzec typu zdarzenia publikowanego przez produkt (`<productKey>.<zasób>.<zdarzenie>`). */
export const PRODUCT_EVENT_TYPE_REGEX = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9_]*)+$/;
/** Wzorzec nazwy typu zasobu w zdarzeniu produktu (`resourceType`). */
export const PRODUCT_EVENT_RESOURCE_TYPE_REGEX = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_PG_INT32 = 2_147_483_647;

/** Pojedyncza koperta zdarzenia wysyłana przez serwer produktu do `POST /core/v1/products/{productKey}/events`. */
export const PublishProductEventInput = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    type: z
      .string()
      .max(128, "Typ zdarzenia może mieć co najwyżej 128 znaków")
      .regex(PRODUCT_EVENT_TYPE_REGEX, "Nieprawidłowy format typu zdarzenia"),
    version: z.number().int().min(1).max(1000),
    resourceType: z.string().regex(PRODUCT_EVENT_RESOURCE_TYPE_REGEX, "Nieprawidłowy format typu zasobu"),
    resourceId: z.string().min(1).max(128),
    resourceVersion: z.number().int().min(0).max(MAX_PG_INT32),
    occurredAt: IsoDatetime,
    /** Odbiorcy zdarzenia skierowanego (ADR-0128). Bez listy zdarzenie dostają wszystkie produkty firmy. */
    recipients: z
      .array(z.string().regex(EVENT_SOURCE_PATTERN, "Nieprawidłowy klucz produktu"))
      .min(1, "Podaj co najmniej jednego odbiorcę")
      .max(EVENT_RECIPIENTS_MAX, `Zdarzenie może mieć co najwyżej ${EVENT_RECIPIENTS_MAX} odbiorców`)
      .refine((keys) => new Set(keys).size === keys.length, "Odbiorcy nie mogą się powtarzać")
      .optional(),
    data: z.record(z.string(), z.unknown()).refine(
      (value) => {
        const size = jsonUtf8ByteLength(value);
        return size !== null && size <= MAX_PRODUCT_EVENT_DATA_BYTES;
      },
      { message: `Pole data nie może przekraczać ${MAX_PRODUCT_EVENT_DATA_BYTES} bajtów po serializacji JSON` },
    ),
  })
  .strict();
export type PublishProductEventInput = z.infer<typeof PublishProductEventInput>;

/** Paczka 1–50 zdarzeń wysyłana przez serwer produktu (`core:events.publish`). */
export const PublishProductEventsRequest = z
  .object({
    events: z
      .array(PublishProductEventInput)
      .min(1, "Podaj co najmniej jedno zdarzenie")
      .max(MAX_PUBLISH_PRODUCT_EVENTS, `Jednorazowo można wysłać co najwyżej ${MAX_PUBLISH_PRODUCT_EVENTS} zdarzeń`),
  })
  .strict();
export type PublishProductEventsRequest = z.infer<typeof PublishProductEventsRequest>;

export const PublishProductEventsResult = z.object({
  accepted: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
});
export type PublishProductEventsResult = z.infer<typeof PublishProductEventsResult>;

// ── Dziennik zdarzeń firmy (MonoriseCore#63, ADR-0039, ADR-0041, ADR-0105) ─────────────────────────

export const AUDIT_LOG_RETENTION_DAYS = 730;
export const AUDIT_LOG_RETENTION_MS = AUDIT_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export const AuditActorType = z.enum(["ACCOUNT", "OPERATOR", "SYSTEM", "PRODUCT"]);
export type AuditActorType = z.infer<typeof AuditActorType>;

export const AuditActionFilter = z.string().trim().min(1).max(120);
export const AuditResourceTypeFilter = z.string().trim().min(1).max(64);
export const AuditResourceIdFilter = z.string().trim().min(1).max(256);

/** Wzorzec akcji audytu zgłaszanej przez produkt (`<productKey>.<zasób>.<akcja>`). */
export const PRODUCT_AUDIT_ACTION_REGEX = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9_]*)+$/;

/** Wpis audytu wysyłany przez serwer produktu do `POST /core/v1/organizations/{organizationId}/audit-log`. */
export const CreateProductAuditEntry = z
  .object({
    action: z
      .string()
      .max(
        PRODUCT_AUDIT_ACTION_MAX_LENGTH,
        `Nazwa akcji może mieć co najwyżej ${PRODUCT_AUDIT_ACTION_MAX_LENGTH} znaków`,
      )
      .regex(PRODUCT_AUDIT_ACTION_REGEX, "Nieprawidłowy format nazwy akcji"),
    resourceType: z.string().trim().min(1).max(64),
    resourceId: z.string().trim().min(1).max(256),
    actorAccountId: z.uuid().nullable().optional(),
    metadata: z
      .record(z.string(), z.unknown())
      .default({})
      .refine(
        (value) => {
          const size = jsonUtf8ByteLength(value);
          return size !== null && size <= MAX_PRODUCT_AUDIT_METADATA_BYTES;
        },
        {
          message: `Pole metadata nie może przekraczać ${MAX_PRODUCT_AUDIT_METADATA_BYTES} bajtów po serializacji JSON`,
        },
      ),
  })
  .strict();
export type CreateProductAuditEntry = z.infer<typeof CreateProductAuditEntry>;

export const ProductAuditLogResult = z.object({
  id: z.uuid(),
  createdAt: z.string(),
});
export type ProductAuditLogResult = z.infer<typeof ProductAuditLogResult>;

export const ListAuditLogQuery = PageQuery.extend({
  actorAccountId: z.uuid().optional(),
  actorType: AuditActorType.optional(),
  action: AuditActionFilter.optional(),
  resourceType: AuditResourceTypeFilter.optional(),
  resourceId: AuditResourceIdFilter.optional(),
  supportAccessGrantId: z.uuid().optional(),
  from: IsoDatetime.optional(),
  to: IsoDatetime.optional(),
}).superRefine((data, ctx) => {
  if (data.from && data.to && Date.parse(data.from) > Date.parse(data.to)) {
    ctx.addIssue({
      code: "custom",
      path: ["to"],
      message: "Data to nie może być wcześniejsza niż from",
    });
  }
});
export type ListAuditLogQuery = z.infer<typeof ListAuditLogQuery>;

export const AuditLogEntry = z.object({
  id: z.uuid(),
  actorType: AuditActorType,
  actorAccountId: z.uuid().nullable(),
  actorDisplayName: z.string().nullable(),
  product: ProductKey.nullable(),
  /** Nazwa produktu, który zapisał wpis (`actorType = PRODUCT`, ADR-0105) albo z którego pochodzi zmiana. */
  productName: z.string().nullable(),
  action: z.string(),
  actionLabel: z.string(),
  resourceType: z.string(),
  resourceId: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  requestId: z.string().nullable(),
  supportAccessGrantId: z.uuid().nullable(),
  createdAt: z.string(),
});
export type AuditLogEntry = z.infer<typeof AuditLogEntry>;
