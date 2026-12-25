import {
  CalendarYear,
  CORE_PERMISSIONS,
  CreateAppAccess,
  CreateEmployee,
  CreateInvitation,
  CreateNotification,
  CreateOrganizationDayOff,
  CreateOrganizationDomain,
  CreateProductResourceRole,
  CreateRole,
  CreateRoleAssignment,
  CreateSupportAccessGrant,
  CreateUnit,
  DeleteProductResourceRoleQuery,
  DeleteProductResourceRolesQuery,
  DIRECTORY_READ_SCOPE,
  effectiveWorkSchedule,
  emailDomain,
  EVENTS_READ_SCOPE,
  EVENTS_PUBLISH_SCOPE,
  AUDIT_WRITE_SCOPE,
  EMPLOYEES_SYNC_SCOPE,
  HrCreateEmployee,
  HrUpdateEmployee,
  CreateProductAuditEntry,
  PublishProductEventsRequest,
  ProductEventsQuery,
  EntitlementStatus,
  getNotificationCategory,
  IDEMPOTENCY_REPLAYED_HEADER,
  InvitationStatus,
  isFreeEmailDomain,
  ListAuditLogQuery,
  ListProductResourceRolesQuery,
  MAX_DIRECTORY_FILTER_IDS,
  MAX_PRODUCT_RESOURCE_ROLES_PER_RESOURCE,
  normalizeEmail,
  NOTIFICATIONS_SEND_SCOPE,
  organizationAccountDeactivated,
  organizationAccountReactivated,
  organizationAppAccessGranted,
  organizationAppAccessRevoked,
  organizationEmployeeCreated,
  organizationEmployeeUpdated,
  organizationUnitArchived,
  organizationUnitCreated,
  organizationUnitMemberAdded,
  organizationUnitMemberRemoved,
  organizationUnitUpdated,
  PERMISSIONS_READ_SCOPE,
  PERMISSIONS_REGISTER_SCOPE,
  ProductKey,
  PutUnitMember,
  RegisterPushDevice,
  ReportUsage,
  RESOURCE_ROLES_WRITE_SCOPE,
  SetOrganizationMfaRequirement,
  TransferOrganizationOwner,
  UnitStatus,
  UpdateBillingProfile,
  UpdateEmployee,
  UpdateNotificationPreference,
  UpdateOrganization,
  UpdateRole,
  UpdateUnit,
  INVOICES_READ_SCOPE,
  InvoiceFile,
  USAGE_REPORT_SCOPE,
  VerifyOrganizationDomain,
  workScheduleEquals,
  AnonymizeEmployee,
  CompleteDataExportPart,
  CompleteDataRequest,
  CreateDataExportFile,
  DATA_REQUESTS_WRITE_SCOPE,
  ListDataRequestsFilter,
  type ApiErrorBody,
  type ApiResponse,
  type AppAccess,
  type DirectoryEmployee,
  type DirectoryOrganization,
  type DirectoryUnit,
  type DirectoryUnitMember,
  type AccountStatus,
  type Employee,
  type EmployeeMfa,
  type Entitlement,
  type Health,
  type MachineTokenClaims,
  type Me,
  type OrganizationDomain,
  type OrganizationOwner,
  type ProductInvoice,
  type Permission,
  type ProductResourceRole,
  type Role,
  type RoleAssignment,
  type ScopeType,
  type Unit,
  type UnitMember,
} from "@core/contracts";
import { ADMIN_API_PREFIX } from "@core/contracts/admin";
import {
  accountApps,
  mfaRequiredAccountIds,
  Prisma,
  resetAccountMfa,
  revokeUserAuthTokens,
  uuidv7,
  withOrganization,
  type PrismaClient,
  type Tx,
} from "@core/db";
import { PermissionError, type PermissionSnapshot } from "@monorise-team/permissions";
import type { DataExports } from "@monorise-team/sdk/exports";
import Fastify, { type FastifyInstance, type FastifyRequest, type RouteOptions } from "fastify";
import { z } from "zod";
import { lockAccount, mfaResetAuditMetadata } from "./account-mfa.js";
import { registerAdminRoutes } from "./admin/server.js";
import {
  AuditCursorError,
  decodeAuditCursor,
  listAuditLogEntries,
  writeAudit,
  writeProductAudit,
  findSupportActor,
  type ProductAuditSupportActor,
  type AuditLogCursor,
} from "./audit.js";
import {
  assertCanAssignInScope,
  assertCanDelegateRole,
  assertCanManageAppAccessForUnits,
  assertCanManageEmployeeInUnits,
  canManageEmployeeInUnits,
  assertCorePermission,
  canViewAllAppAccess,
  canViewAllRoleAssignments,
  hasAnyAppAccessManagePermission,
  hasAnyRoleAssignPermission,
  loadPermissionSnapshot,
  toGrantScope,
} from "./authorization.js";
import { assertCanReadBillingProfile, getBillingProfile, saveBillingProfile } from "./billing-profile.js";
import {
  CalendarError,
  createOrganizationDayOff,
  deleteOrganizationDayOff,
  getDirectoryCalendar,
  getOrganizationCalendar,
} from "./calendar.js";
import {
  addDataExportPartFile,
  claimDataExport,
  completeDataExportPart,
  createDataExport,
  createDataExportDownload,
  DataExportError,
  listDataExports,
} from "./data-exports.js";
import {
  anonymizeEmployee,
  completeDataRequestPart,
  DataRequestError,
  listDataRequests,
  lockEmployee,
} from "./data-requests.js";
import type { ExportStorage } from "./export-storage.js";
import {
  addOrganizationDomain,
  commitVerifyOrganizationDomain,
  deleteOrganizationDomain,
  DomainError,
  getOrganizationForCaller,
  lockOrganizationDomains,
  prepareVerifyOrganizationDomain,
  serializeWorkSchedule,
  setOrganizationMfaRequirement,
  setPrimaryOrganizationDomain,
  updateOrganization,
  type DomainServiceOptions,
  type PreparedDomainVerification,
  type ResolveTxtFn,
} from "./domains.js";
import { isEntitlementActive } from "./entitlements.js";
import { readProductEventFeed } from "./event-feed.js";
import { ApiFailure, paginateRows, parseInput, parsePageQuery, send, sendList } from "./http.js";
import {
  accountPrincipal,
  clientPrincipal,
  computeRequestHash,
  executeWithIdempotency,
  extractIdempotencyKeyHeader,
  IdempotencyError,
  parseIdempotencyKeyHeader,
} from "./idempotency.js";
import {
  createInvitation,
  InvitationError,
  MAIL_OUTBOX_DELIVERY_SELECT,
  resendInvitation,
  revokeInvitation,
  serializeInvitation,
  type InvitationActor,
} from "./invitations.js";
import {
  createInvoiceDownload,
  getInvoice,
  listInvoices,
  resolveInvoiceSettings,
  type InvoiceSettings,
} from "./invoices.js";
import { formatMailError, type MailOutboxWorker } from "./mail-outbox.js";
import { mfaResetMail, sendMail, type OutgoingMail } from "./mail.js";
import {
  acceptsHtml,
  createNotification,
  inspectUnsubscribeToken,
  listNotificationPreferencesForAccount,
  NotificationError,
  redactUnsubscribeUrlTokens,
  renderUnsubscribeConfirmHtml,
  renderUnsubscribeDoneHtml,
  renderUnsubscribeInvalidHtml,
  resolveNotificationsUnsubscribeSecret,
  UNSUBSCRIBE_HTML_HEADERS,
  unsubscribeNotificationByToken,
  updateNotificationPreferenceForAccount,
  validateActionUrlOrigin,
  type CreateNotificationOutcome,
  type NotificationAuditMeta,
} from "./notifications.js";
import { buildOpenApiDocument } from "./openapi.js";
import { claimDataDeletion } from "./organization-deletion.js";
import { bumpAuthzRevisions, emitCoreEvent } from "./outbox.js";
import { hasActiveEntitlementForWrite, ProductEventsError, publishProductEvents } from "./product-events.js";
import { ManifestValidationError, registerPermissions } from "./permissions-registry.js";
import { registerPushDevice, removePushDevice } from "./push-devices.js";
import { registerRoleTemplates } from "./role-templates-registry.js";
import { ROUTES, toFastifyPath, type RouteDefinition } from "./routes.js";
import {
  createSupportAccessGrant,
  listSupportAccessGrants,
  loadSupportSnapshot,
  revokeSupportAccessGrant,
  SUPPORT_ACCESS_RESOURCE_TYPE,
  SupportAccessError,
} from "./support-access.js";
import type { MachineTokenVerifier, OperatorTokenVerifier, TokenVerifier } from "./tokens.js";
import {
  DEFAULT_STORAGE_LIMIT_BYTES,
  getOrganizationUsage,
  reportProductUsage,
  UsageError,
  type UsageLimits,
} from "./usage.js";
import type { WorkerLoop } from "./worker-loop.js";

export interface ServerOptions {
  db: PrismaClient;
  verifyToken: TokenVerifier;
  verifyMachineToken: MachineTokenVerifier;
  /** Tokeny operatorów Monorise (ADR-0025). Bez tego wejście administracyjne `/core/admin/v1` nie istnieje. */
  verifyOperatorToken?: OperatorTokenVerifier | undefined;
  logger?: boolean;
  /** Sekret HMAC-SHA256 do wyliczania rekordów DNS TXT domen (`CORE_DOMAIN_VERIFICATION_SECRET`). */
  domainVerificationSecret?: string | undefined;
  /** Sekret HMAC-SHA256 do podpisywania tokenów wypisania z powiadomień (`CORE_NOTIFICATIONS_UNSUBSCRIBE_SECRET`). */
  notificationsUnsubscribeSecret?: string | undefined;
  /** Czy Core wysyła push (ADR-0124); bez tego kolejka push zostaje pusta, a e-maile działają normalnie. */
  pushEnabled?: boolean | undefined;
  /** Tylko lokalnie: czy zezwolić na `trustLocally: true` w weryfikacji domeny (`CORE_DEV_TRUST_DOMAINS=1`). */
  devTrustDomains?: boolean | undefined;
  /** Sieci load balancera (`CORE_TRUSTED_PROXIES`): tylko ich wpisy w `X-Forwarded-For` ustalają adres w dzienniku. */
  trustedProxies?: string[] | undefined;
  /** Domyślny limit miejsca na pliki firmy w bajtach (`CORE_STORAGE_LIMIT_BYTES`, ADR-0121). */
  storageLimitBytes?: number | undefined;
  /** Skąd Core przyjmuje faktury za Monorise (ADR-0127); domyślnie ze zmiennych środowiskowych. */
  invoiceSettings?: InvoiceSettings | undefined;
  /** Magazyn plików eksportu danych firmy i faktur (S3 albo lokalne MinIO, ADR-0120, ADR-0127). */
  exportStorage?: ExportStorage | undefined;
  /** Nadpisanie funkcji odpytywania DNS TXT (np. w testach). */
  resolveTxt?: ResolveTxtFn | undefined;
  /** Opcjonalny worker kolejki poczty budzony po zatwierdzeniu tworzenia lub ponowienia zaproszenia. */
  mailOutboxWorker?: Pick<MailOutboxWorker, "wake"> | undefined;
  /** Opcjonalny proces wysyłki push budzony po zleceniu powiadomienia na telefon. */
  pushOutboxWorker?: Pick<WorkerLoop, "wake"> | undefined;
  /** Opcjonalna pętla części Core w eksporcie danych firmy, budzona po zleceniu eksportu. */
  coreDataExports?: Pick<DataExports, "wake"> | undefined;
  /** Nadpisanie bieżącego czasu (do deterministycznych testów wygasania zaproszeń). */
  now?: (() => Date) | undefined;
  /** Opcjonalny hook wywoływany przy rejestracji każdej ścieżki Fastify (używany w testach OpenAPI). */
  onRoute?: (route: RouteOptions) => void;
}

interface Caller {
  accountId: string;
  organizationId: string;
  employeeId: string;
  isOwner: boolean;
  authzRevision: number;
  /** Aplikacja z pola `azp` tokenu. */
  clientId: string | null;
  tokenIssuedAt: number;
}

interface MachineCaller {
  clientId: string;
  scopes: Set<string>;
}

const EmployeeIdParams = z.object({ employeeId: z.uuid() });
const UnitIdParams = z.object({ unitId: z.uuid() });
const UnitMemberParams = z.object({ unitId: z.uuid(), employeeId: z.uuid() });
const ProductKeyParams = z.object({ productKey: ProductKey });
const RoleIdParams = z.object({ roleId: z.uuid() });
const PushDeviceIdParams = z.object({ deviceId: z.uuid() });
const AssignmentIdParams = z.object({ assignmentId: z.uuid() });
const AppAccessIdParams = z.object({ appAccessId: z.uuid() });
const InvitationIdParams = z.object({ invitationId: z.uuid() });
const DomainIdParams = z.object({ domainId: z.uuid() });
const DayOffIdParams = z.object({ dayOffId: z.uuid() });
const SupportAccessGrantIdParams = z.object({ grantId: z.uuid() });
const InvoiceIdParams = z.object({ invoiceId: z.uuid() });
const InvoiceFileParams = InvoiceIdParams.extend({ file: InvoiceFile });
const OrganizationIdParams = z.object({ organizationId: z.uuid() });
const OrganizationProductParams = OrganizationIdParams.extend(ProductKeyParams.shape);
const OrganizationProductInvoiceParams = OrganizationProductParams.extend(InvoiceIdParams.shape);
const OrganizationProductAssignmentParams = OrganizationProductParams.extend(AssignmentIdParams.shape);
const QueryCalendarYear = z.union([
  CalendarYear,
  z
    .string()
    .regex(/^\d{4}$/, "Podaj czterocyfrowy rok kalendarzowy (np. 2026)")
    .transform((value) => Number(value))
    .pipe(CalendarYear),
]);
const OrganizationCalendarQuery = z.object({
  year: QueryCalendarYear,
});
const DirectoryCalendarQuery = z.object({
  organizationId: z.uuid(),
  year: QueryCalendarYear,
});
const ListInvitationsFilter = z.object({ status: InvitationStatus.optional() });
const PermissionSnapshotQuery = z.object({
  organizationId: z.uuid(),
  accountId: z.uuid(),
});
const RepeatableUuidFilter = z
  .union([z.uuid().transform((id) => [id]), z.array(z.uuid()).max(MAX_DIRECTORY_FILTER_IDS)])
  .optional();
const DirectoryUnitsFilter = z.object({
  organizationId: z.uuid(),
  status: UnitStatus.optional(),
});
const DirectoryUnitMembersFilter = z.object({
  organizationId: z.uuid(),
  unitId: RepeatableUuidFilter,
});
const DirectoryEmployeesFilter = z.object({
  organizationId: z.uuid(),
  employeeId: RepeatableUuidFilter,
});
const DirectoryOrganizationQuery = z.object({
  organizationId: z.uuid(),
});
const ListUnitsFilter = z.object({ status: UnitStatus.optional() });
const ListEntitlementsFilter = z.object({ status: EntitlementStatus.optional() });
const QueryBoolean = z
  .union([z.boolean(), z.enum(["true", "false"]).transform((value) => value === "true")])
  .default(false);
const QueryBooleanDefaultTrue = z
  .union([z.boolean(), z.enum(["true", "false"]).transform((value) => value === "true")])
  .default(true);
const ListPermissionsFilter = z.object({
  product: ProductKey.optional(),
  includeDeprecated: QueryBoolean,
});
const ListRolesFilter = z.object({
  product: ProductKey.optional(),
  includeTemplates: QueryBooleanDefaultTrue,
  includeArchived: QueryBoolean,
});
const ListRoleAssignmentsFilter = z.object({
  accountId: z.uuid().optional(),
  roleId: z.uuid().optional(),
});
const ListAppAccessFilter = z.object({
  accountId: z.uuid().optional(),
  product: ProductKey.optional(),
  includeRevoked: QueryBoolean,
});
/**
 * Serializuje zapisy w drzewie jednostek jednej firmy na czas transakcji (wspólny klucz z wyzwalaczem
 * `prevent_organization_unit_cycle`), żeby równoległe sprawdzenia archiwizacji, członków i cykli nie ścigały się.
 */
async function lockOrganizationUnits(tx: Tx, organizationId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('organization_units:' || ${organizationId}::uuid::text, 0))`;
}

/** Serializuje zapisy na roli i przypisaniach tej roli (archiwizacja vs nowe przypisanie). */
async function lockRole(tx: Tx, roleId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('role:' || ${roleId}::uuid::text, 0))`;
}

/** Serializuje zapisy tego samego służbowego adresu e-mail w jednej firmie na czas transakcji. */
async function lockEmployeeWorkEmail(tx: Tx, organizationId: string, normalizedEmail: string): Promise<void> {
  const lockKey = `employee_work_email:${organizationId}:${normalizedEmail}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 0))`;
}

/** Serializuje zapisy przypisań ról produktu na tym samym zasobie w firmie (limit na zasób). */
async function lockProductResourceRoles(
  tx: Tx,
  organizationId: string,
  productId: string,
  resourceId: string,
): Promise<void> {
  const lockKey = `product_resource_roles:${organizationId}:${productId}:${resourceId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 0))`;
}

/**
 * Normalizuje służbowy adres e-mail pracownika i sprawdza reguły firmy: brak darmowej domeny (ADR-0019),
 * zweryfikowana domena tej firmy (`VERIFIED`) oraz brak duplikatu wśród pracowników i kont firmy.
 */
async function validateOrganizationWorkEmail(
  tx: Tx,
  organizationId: string,
  rawEmail: string,
  excludeEmployeeId?: string,
): Promise<string> {
  const normalized = normalizeEmail(rawEmail);
  const domain = emailDomain(normalized);
  if (!domain || isFreeEmailDomain(domain)) {
    throw new ApiFailure(
      422,
      "EMAIL_DOMAIN_NOT_ALLOWED",
      "Służbowy adres e-mail nie może należeć do darmowej skrzynki pocztowej",
      [{ field: "workEmail", message: "Darmowe domeny pocztowe nie mogą należeć do firmy" }],
    );
  }

  // Serializujemy względem usuwania domen firmy (DELETE /organization/domains/{domainId})
  await lockOrganizationDomains(tx, organizationId);

  const verifiedDomain = await tx.organizationDomain.findFirst({
    where: { organizationId, domain, status: "VERIFIED" },
    select: { id: true },
  });
  if (!verifiedDomain) {
    throw new ApiFailure(
      422,
      "EMAIL_DOMAIN_NOT_ALLOWED",
      "Służbowy adres e-mail musi należeć do zweryfikowanej domeny firmy",
      [{ field: "workEmail", message: "Domena adresu e-mail nie jest zweryfikowaną domeną tej firmy" }],
    );
  }

  await lockEmployeeWorkEmail(tx, organizationId, normalized);

  const [duplicateEmployee, duplicateAccount] = await Promise.all([
    tx.employee.findFirst({
      where: {
        organizationId,
        workEmail: { equals: normalized, mode: "insensitive" },
        ...(excludeEmployeeId !== undefined ? { id: { not: excludeEmployeeId } } : {}),
      },
      select: { id: true },
    }),
    tx.account.findFirst({
      where: {
        organizationId,
        normalizedEmail: { equals: normalized, mode: "insensitive" },
        ...(excludeEmployeeId !== undefined ? { employeeId: { not: excludeEmployeeId } } : {}),
      },
      select: { id: true },
    }),
  ]);
  if (duplicateEmployee || duplicateAccount) {
    throw new ApiFailure(409, "CONFLICT", "Ten służbowy adres e-mail jest już używany w tej firmie");
  }

  return normalized;
}

function isUniqueViolation(error: unknown): boolean {
  const err = error as { code?: string; message?: string } | null;
  if (err?.code === "P2002" || err?.code === "23505") return true;
  return /duplicate key value violates unique constraint/i.test(String(err?.message ?? ""));
}

function serializeEmployee(
  employee: {
    id: string;
    account?: { id: string; status: AccountStatus } | null;
    firstName: string;
    lastName: string;
    workEmail: string | null;
    jobTitle: string | null;
    workSchedule?: unknown;
    status: Employee["status"];
  },
  mfa?: EmployeeMfa | null,
): Employee {
  return {
    id: employee.id,
    accountId: employee.account?.id ?? null,
    accountStatus: employee.account?.status ?? null,
    firstName: employee.firstName,
    lastName: employee.lastName,
    workEmail: employee.workEmail,
    jobTitle: employee.jobTitle,
    workSchedule: serializeWorkSchedule(employee.workSchedule),
    status: employee.status,
    ...(mfa !== undefined ? { mfa } : {}),
  };
}

function serializeUnit(unit: {
  id: string;
  parentId: string | null;
  name: string;
  type: Unit["type"];
  status: Unit["status"];
  createdAt: Date;
  updatedAt: Date;
}): Unit {
  return {
    id: unit.id,
    parentId: unit.parentId,
    name: unit.name,
    type: unit.type,
    status: unit.status,
    createdAt: unit.createdAt.toISOString(),
    updatedAt: unit.updatedAt.toISOString(),
  };
}

function serializeUnitMember(membership: {
  unitId: string;
  employeeId: string;
  role: UnitMember["role"];
  joinedAt: Date;
  employee: {
    id: string;
    account?: { id: string; status: AccountStatus } | null;
    firstName: string;
    lastName: string;
    workEmail: string | null;
    jobTitle: string | null;
    workSchedule?: unknown;
    status: Employee["status"];
  };
}): UnitMember {
  return {
    unitId: membership.unitId,
    employeeId: membership.employeeId,
    role: membership.role,
    joinedAt: membership.joinedAt.toISOString(),
    employee: serializeEmployee(membership.employee),
  };
}

function serializePermission(permission: {
  key: string;
  description: string;
  deprecatedAt: Date | null;
  product: { key: string } | null;
}): Permission {
  return {
    key: permission.key,
    product: permission.product?.key ?? null,
    description: permission.description,
    deprecated: permission.deprecatedAt !== null,
  };
}

function serializeRole(role: {
  id: string;
  organizationId: string | null;
  key: string | null;
  name: string;
  description: string | null;
  copiedFromRoleId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  product: { key: string } | null;
  permissions: { permission: { key: string } }[];
}): Role {
  return {
    id: role.id,
    key: role.key,
    product: role.product?.key ?? null,
    name: role.name,
    description: role.description,
    isTemplate: role.organizationId === null,
    copiedFromRoleId: role.copiedFromRoleId,
    archivedAt: role.archivedAt ? role.archivedAt.toISOString() : null,
    permissions: role.permissions.map((rp) => rp.permission.key).sort(),
    createdAt: role.createdAt.toISOString(),
    updatedAt: role.updatedAt.toISOString(),
  };
}

function serializeRoleAssignment(assignment: {
  id: string;
  accountId: string;
  roleId: string;
  scopeType: ScopeType;
  scopeId: string | null;
  validFrom: Date | null;
  validUntil: Date | null;
  grantedByAccountId: string;
  createdAt: Date;
}): RoleAssignment {
  return {
    id: assignment.id,
    accountId: assignment.accountId,
    roleId: assignment.roleId,
    scopeType: assignment.scopeType,
    scopeId: assignment.scopeId,
    validFrom: assignment.validFrom ? assignment.validFrom.toISOString() : null,
    validUntil: assignment.validUntil ? assignment.validUntil.toISOString() : null,
    grantedByAccountId: assignment.grantedByAccountId,
    createdAt: assignment.createdAt.toISOString(),
  };
}

function serializeEntitlement(
  entitlement: {
    id: string;
    planId: string | null;
    sourceType: Entitlement["sourceType"];
    status: Entitlement["status"];
    startsAt: Date;
    endsAt: Date | null;
    suspendedReason: Entitlement["suspendedReason"];
    createdAt: Date;
    updatedAt: Date;
    product: { key: string };
  },
  now: Date = new Date(),
): Entitlement {
  return {
    id: entitlement.id,
    product: entitlement.product.key,
    planId: entitlement.planId,
    sourceType: entitlement.sourceType,
    status: entitlement.status,
    isActive: isEntitlementActive(entitlement, now),
    startsAt: entitlement.startsAt.toISOString(),
    endsAt: entitlement.endsAt ? entitlement.endsAt.toISOString() : null,
    suspendedReason: entitlement.suspendedReason,
    createdAt: entitlement.createdAt.toISOString(),
    updatedAt: entitlement.updatedAt.toISOString(),
  };
}

function serializeAppAccess(access: {
  id: string;
  accountId: string;
  status: AppAccess["status"];
  grantedByAccountId: string;
  createdAt: Date;
  revokedAt: Date | null;
  product: { key: string };
}): AppAccess {
  return {
    id: access.id,
    accountId: access.accountId,
    product: access.product.key,
    status: access.status,
    grantedByAccountId: access.grantedByAccountId,
    createdAt: access.createdAt.toISOString(),
    revokedAt: access.revokedAt ? access.revokedAt.toISOString() : null,
  };
}

async function resolveActiveRolePermissions(
  tx: Tx,
  productId: string | null,
  productLabel: string,
  keys: readonly string[],
): Promise<{ id: string; key: string }[]> {
  const found = await tx.permission.findMany({
    where: { key: { in: [...keys] } },
    select: { id: true, key: true, productId: true, deprecatedAt: true },
  });
  const byKey = new Map(found.map((perm) => [perm.key, perm]));
  const details: ApiErrorBody["details"] = [];
  const resolved: { id: string; key: string }[] = [];

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const perm = byKey.get(key);
    if (!perm) {
      details.push({ field: `permissions.${i}`, message: `Nieznane uprawnienie "${key}"` });
    } else if (perm.deprecatedAt !== null) {
      details.push({ field: `permissions.${i}`, message: `Uprawnienie "${key}" jest wycofane` });
    } else if (perm.productId !== productId) {
      details.push({
        field: `permissions.${i}`,
        message: `Uprawnienie "${key}" nie należy do produktu "${productLabel}"`,
      });
    } else {
      resolved.push({ id: perm.id, key: perm.key });
    }
  }

  if (details.length > 0) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Nieprawidłowe uprawnienia roli", details);
  }
  return resolved;
}

function isCycleError(error: unknown): boolean {
  const text =
    String((error as { code?: string; message?: string })?.code ?? "") + String((error as Error)?.message ?? "");
  return text.includes("organization_units_no_cycle") || /unit cycle detected/i.test(text);
}

async function createsUnitCycle(tx: Tx, unitId: string, candidateParentId: string): Promise<boolean> {
  if (candidateParentId === unitId) return true;
  const units = await tx.organizationUnit.findMany({ select: { id: true, parentId: true } });
  const parentById = new Map(units.map((unit) => [unit.id, unit.parentId]));
  const visited = new Set<string>();
  let current: string | null | undefined = candidateParentId;
  while (current) {
    if (current === unitId) return true;
    if (visited.has(current)) break;
    visited.add(current);
    current = parentById.get(current);
  }
  return false;
}

/**
 * Najpierw istnienie jednostki (404), potem uprawnienie (403): jednostka innej firmy albo nieistniejąca
 * zawsze daje NOT_FOUND, zgodnie ze standardem API, a osoba bez uprawnień nie dostaje mylącego 403.
 */
async function assertUnitExists(tx: Tx, unitId: string, message: string): Promise<void> {
  const unit = await tx.organizationUnit.findUnique({ where: { id: unitId }, select: { id: true } });
  if (!unit) throw new ApiFailure(404, "NOT_FOUND", message);
}

/**
 * Dodaje osobę do jednostki albo zmienia jej rolę w jednostce (bez sprawdzania uprawnień: robi to wywołujący).
 * Wspólne dla `PUT /units/{unitId}/members/{employeeId}` i zaproszenia z ustawieniami (ADR-0118).
 */
async function upsertUnitMembership(
  tx: Tx,
  request: FastifyRequest,
  who: Caller,
  input: { unitId: string; employeeId: string; role: PutUnitMember["role"] },
) {
  const unit = await tx.organizationUnit.findUnique({
    where: { id: input.unitId },
    select: { id: true, status: true },
  });
  if (!unit) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono jednostki organizacyjnej");
  if (unit.status === "ARCHIVED") {
    throw new ApiFailure(409, "CONFLICT", "Nie można zmieniać członków zarchiwizowanej jednostki");
  }
  await lockEmployee(tx, input.employeeId);
  const employee = await tx.employee.findUnique({
    where: { id: input.employeeId },
    select: { status: true },
  });
  if (!employee) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono pracownika");
  if (employee.status === "ANONYMIZED") {
    throw new ApiFailure(409, "CONFLICT", "Nie można dodać do jednostki osoby, której dane usunięto");
  }
  const previous = await tx.unitMembership.findUnique({
    where: { unitId_employeeId: { unitId: input.unitId, employeeId: input.employeeId } },
    select: { role: true },
  });
  const saved = await tx.unitMembership.upsert({
    where: { unitId_employeeId: { unitId: input.unitId, employeeId: input.employeeId } },
    create: {
      id: uuidv7(),
      organizationId: who.organizationId,
      unitId: input.unitId,
      employeeId: input.employeeId,
      role: input.role,
    },
    update: { role: input.role },
    include: { employee: { include: { account: { select: { id: true, status: true } } } } },
  });
  // Nowe członkostwo albo zmiana roli: `added` z bieżącą i poprzednią rolą (`null` = nowa osoba w dziale,
  // ADR-0123); członkostwo podbija wersję jednostki
  if (previous?.role !== saved.role) {
    const bumped = await tx.organizationUnit.update({
      where: { id: input.unitId },
      data: { version: { increment: 1 } },
      select: { version: true },
    });
    await emitCoreEvent(
      tx,
      organizationUnitMemberAdded,
      {
        organizationId: who.organizationId,
        resourceType: "unit",
        resourceId: input.unitId,
        resourceVersion: bumped.version,
      },
      { employeeId: input.employeeId, role: saved.role, previousRole: previous?.role ?? null },
    );
  }
  await writeAudit(tx, request, who, {
    action: "unit.member.set",
    resourceType: "unit_member",
    resourceId: saved.id,
    metadata: {
      unitId: input.unitId,
      employeeId: input.employeeId,
      role: saved.role,
    },
  });
  return saved;
}

/**
 * Przypisuje rolę kontu po sprawdzeniu zakresu i reguły delegowania (ADR-0035). Wywołujący blokuje rolę
 * (`lockRole`) i wczytuje migawkę. Wspólne dla `POST /role-assignments` i zaproszenia z ustawieniami (ADR-0118).
 */
async function createRoleAssignmentFor(
  tx: Tx,
  request: FastifyRequest,
  who: Caller,
  snapshot: PermissionSnapshot,
  input: {
    accountId: string;
    roleId: string;
    scopeType: CreateRoleAssignment["scopeType"];
    scopeId?: string | null | undefined;
    validFrom?: string | null | undefined;
    validUntil?: string | null | undefined;
  },
) {
  const scopeId = input.scopeType === "ORGANIZATION" ? null : (input.scopeId ?? null);
  const grantScope = toGrantScope(input.scopeType, scopeId);

  assertCanAssignInScope(snapshot, grantScope);

  const account = await tx.account.findUnique({
    where: { id: input.accountId },
    select: { id: true, status: true },
  });
  if (!account) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono konta");
  }
  if (account.status === "DEACTIVATED") {
    throw new ApiFailure(409, "CONFLICT", "Nie można nadać roli wyłączonemu kontu");
  }

  const role = await tx.role.findUnique({
    where: { id: input.roleId },
    include: {
      permissions: { select: { permission: { select: { key: true, deprecatedAt: true } } } },
    },
  });
  if (!role) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono roli");
  }
  if (role.archivedAt !== null) {
    throw new ApiFailure(409, "CONFLICT", "Nie można przypisać zarchiwizowanej roli");
  }

  if (input.scopeType === "UNIT" && scopeId) {
    const unit = await tx.organizationUnit.findUnique({
      where: { id: scopeId },
      select: { id: true, status: true },
    });
    if (!unit) {
      throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono jednostki organizacyjnej");
    }
    if (unit.status === "ARCHIVED") {
      throw new ApiFailure(409, "CONFLICT", "Nie można przypisać roli do zarchiwizowanej jednostki");
    }
  }

  const activePermissionKeys = role.permissions
    .filter((rp) => rp.permission.deprecatedAt === null)
    .map((rp) => rp.permission.key);
  assertCanDelegateRole(snapshot, activePermissionKeys, grantScope);

  const assignment = await tx.roleAssignment.create({
    data: {
      id: uuidv7(),
      organizationId: who.organizationId,
      accountId: input.accountId,
      roleId: input.roleId,
      scopeType: input.scopeType,
      scopeId,
      validFrom: input.validFrom ? new Date(input.validFrom) : null,
      validUntil: input.validUntil ? new Date(input.validUntil) : null,
      grantedByAccountId: who.accountId,
    },
  });

  await bumpAuthzRevisions(tx, who.organizationId, { id: input.accountId });

  await writeAudit(tx, request, who, {
    action: "role.assigned",
    resourceType: "role_assignment",
    resourceId: assignment.id,
    metadata: {
      accountId: assignment.accountId,
      roleId: assignment.roleId,
      scopeType: assignment.scopeType,
      scopeId: assignment.scopeId,
      validFrom: assignment.validFrom ? assignment.validFrom.toISOString() : null,
      validUntil: assignment.validUntil ? assignment.validUntil.toISOString() : null,
    },
  });

  return assignment;
}

/**
 * Włącza kontu dostęp do produktu (`core.app_access.manage` w zakresie jednostek pracownika albo Owner).
 * Wspólne dla `POST /app-access` i zaproszenia z ustawieniami (ADR-0118).
 */
async function grantAppAccessFor(
  tx: Tx,
  request: FastifyRequest,
  who: Caller,
  snapshot: PermissionSnapshot,
  now: Date,
  input: { accountId: string; product: string },
) {
  const account = await tx.account.findUnique({
    where: { id: input.accountId },
    select: {
      id: true,
      status: true,
      employee: {
        select: { unitMemberships: { select: { unitId: true } } },
      },
    },
  });
  if (!account) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono konta");
  }

  const unitIds = account.employee.unitMemberships.map((m) => m.unitId);
  assertCanManageAppAccessForUnits(snapshot, unitIds);

  const product = await tx.product.findUnique({
    where: { key: input.product },
    select: { id: true, key: true },
  });
  if (!product) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono produktu");
  }

  // Konto `INVITED` też może dostać dostęp (ADR-0118): migawka produktu i tak jest pusta do aktywacji.
  if (account.status === "DEACTIVATED") {
    throw new ApiFailure(409, "CONFLICT", "Nie można włączyć dostępu do aplikacji wyłączonemu kontu");
  }

  const entitlement = await tx.entitlement.findFirst({
    where: {
      productId: product.id,
      status: "ACTIVE",
      startsAt: { lte: now },
      OR: [{ endsAt: null }, { endsAt: { gt: now } }],
    },
    select: { id: true },
  });
  if (!entitlement) {
    throw new ApiFailure(409, "CONFLICT", "Firma nie ma aktywnego dostępu do tego produktu");
  }

  const existing = await tx.appAccess.findFirst({
    where: { accountId: account.id, productId: product.id, status: "ACTIVE" },
    select: { id: true },
  });
  if (existing) {
    throw new ApiFailure(409, "CONFLICT", "To konto ma już włączony dostęp do tego produktu");
  }

  const access = await tx.appAccess.create({
    data: {
      id: uuidv7(),
      organizationId: who.organizationId,
      accountId: account.id,
      productId: product.id,
      status: "ACTIVE",
      grantedByAccountId: who.accountId,
      revokedAt: null,
    },
    include: { product: { select: { key: true } } },
  });

  const [grantedRevision] = await bumpAuthzRevisions(tx, who.organizationId, { id: account.id });
  if (grantedRevision) {
    await emitCoreEvent(
      tx,
      organizationAppAccessGranted,
      {
        organizationId: who.organizationId,
        resourceType: "account",
        resourceId: account.id,
        resourceVersion: grantedRevision.authzRevision,
      },
      { productKey: product.key, authzRevision: grantedRevision.authzRevision },
    );
  }

  await writeAudit(tx, request, who, {
    action: "app_access.granted",
    resourceType: "app_access",
    resourceId: access.id,
    metadata: {
      accountId: access.accountId,
      product: product.key,
    },
  });

  return access;
}

/** Nazwy sekcji formularza zaproszenia, które Core wskazuje w błędzie (ADR-0118). */
const INVITATION_SECTION_MESSAGES = {
  unitIds: "Nie możesz dodać tej osoby do wybranego działu",
  apps: "Nie możesz włączyć tej osobie wybranej aplikacji",
  roleAssignments: "Nie możesz nadać tej osobie wybranej roli",
} as const;

/**
 * Wykonuje jedną sekcję zaproszenia i dopisuje jej nazwę do błędu: brak uprawnień to `403 PERMISSION_DENIED`
 * z polem sekcji w `details`, a inne błędy API dostają pole sekcji, jeśli nie mają własnych szczegółów.
 * Cała transakcja i tak się wycofuje (albo wszystko, albo nic).
 */
async function inInvitationSection(
  section: keyof typeof INVITATION_SECTION_MESSAGES,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (error instanceof PermissionError) {
      throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnień do wykonania tej operacji", [
        { field: section, message: INVITATION_SECTION_MESSAGES[section] },
      ]);
    }
    if (error instanceof ApiFailure && error.details.length === 0) {
      throw new ApiFailure(error.status, error.code, error.message, [{ field: section, message: error.message }]);
    }
    if (isUniqueViolation(error)) {
      throw new ApiFailure(409, "CONFLICT", "Ustawienia zaproszenia się powtarzają", [
        { field: section, message: "Ta sama rola w tym samym zakresie jest podana dwa razy" },
      ]);
    }
    throw error;
  }
}

const FORM_BODY_LIMIT_BYTES = 16 * 1024;

export interface LoggableRequest {
  method?: string | undefined;
  url?: string | undefined;
  host?: string | undefined;
  hostname?: string | undefined;
  ip?: string | undefined;
  remoteAddress?: string | undefined;
  remotePort?: number | undefined;
  headers?: Record<string, unknown> | undefined;
  socket?: { remoteAddress?: string | undefined; remotePort?: number | undefined } | undefined;
}

/** Adres do logów: bez tokenów wypisania z powiadomień i bez tego, czego szukał operator (np. nazwiska). */
function loggedUrl(url: string): string {
  return url.startsWith(`${ADMIN_API_PREFIX}/`) ? url.split("?", 1)[0]! : redactUnsubscribeUrlTokens(url);
}

/** Serializer żądań Pino w Core API. */
export function requestLogSerializer(request: LoggableRequest) {
  return {
    method: request.method,
    url: typeof request.url === "string" ? loggedUrl(request.url) : request.url,
    host:
      request.host ??
      request.hostname ??
      (typeof request.headers?.host === "string" ? request.headers.host : undefined),
    remoteAddress: request.remoteAddress ?? request.ip ?? request.socket?.remoteAddress,
    remotePort: request.remotePort ?? request.socket?.remotePort,
  };
}

/** Core API: format `{ data, meta, error }` (ADR-0044), firma zawsze z tokenu, dane przez RLS (ADR-0037). */
export function buildServer({
  db,
  verifyToken,
  verifyMachineToken,
  verifyOperatorToken,
  logger = false,
  domainVerificationSecret = process.env.CORE_DOMAIN_VERIFICATION_SECRET,
  notificationsUnsubscribeSecret,
  pushEnabled = false,
  devTrustDomains = false,
  trustedProxies = [],
  storageLimitBytes = DEFAULT_STORAGE_LIMIT_BYTES,
  invoiceSettings = resolveInvoiceSettings(process.env),
  exportStorage,
  resolveTxt,
  mailOutboxWorker,
  pushOutboxWorker,
  coreDataExports,
  now: customNow,
  onRoute,
}: ServerOptions): FastifyInstance {
  const getNow = customNow ?? (() => new Date());
  const app = Fastify({
    logger: logger ? { serializers: { req: requestLogSerializer } } : false,
    routerOptions: { maxParamLength: 1024 },
    trustProxy: trustedProxies.length > 0 ? trustedProxies : false,
    genReqId: () => `req_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
  });
  const openApiDocument = buildOpenApiDocument();
  const usageLimits: UsageLimits = { "storage.bytes": storageLimitBytes };
  const domainOptions: DomainServiceOptions = {
    domainVerificationSecret: domainVerificationSecret?.trim() || undefined,
    devTrustDomains,
    resolveTxt,
  };

  if (onRoute) {
    app.addHook("onRoute", onRoute);
  }

  // RFC 8058: klienci pocztowi wysyłają jednoklikowe wypisanie jako application/x-www-form-urlencoded
  // albo multipart/form-data; oba parsery są ograniczone do 16 KiB i nie wymagają dodatkowych zależności.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: FORM_BODY_LIMIT_BYTES },
    (_request, body, done) => {
      done(null, typeof body === "string" ? body : body.toString("utf8"));
    },
  );
  app.addContentTypeParser(
    "multipart/form-data",
    { parseAs: "string", bodyLimit: FORM_BODY_LIMIT_BYTES },
    (_request, _body, done) => {
      done(null, undefined);
    },
  );

  const getUnsubscribeSecret = (): string =>
    notificationsUnsubscribeSecret?.trim() ||
    resolveNotificationsUnsubscribeSecret({
      env: process.env,
      fallbackSecret: domainVerificationSecret,
    });

  const auditMetaFromRequest = (request: FastifyRequest): NotificationAuditMeta => {
    const header = request.headers["user-agent"];
    return {
      ipAddress: request.ip || null,
      userAgent: typeof header === "string" && header.length > 0 ? header : null,
      requestId: request.id,
    };
  };

  app.setErrorHandler((error, request, reply) => {
    const statusCode = (error as { statusCode?: number }).statusCode;
    const errorCode = (error as { code?: string }).code;
    const failure =
      error instanceof ApiFailure
        ? error
        : error instanceof IdempotencyError
          ? new ApiFailure(error.status, error.code, error.message, error.details)
          : error instanceof InvitationError
            ? new ApiFailure(error.status, error.code, error.message, error.details)
            : error instanceof DomainError
              ? new ApiFailure(error.status, error.code, error.message, error.details)
              : error instanceof NotificationError
                ? new ApiFailure(error.status, error.code, error.message, error.details)
                : error instanceof CalendarError
                  ? new ApiFailure(error.status, error.code, error.message, error.details)
                  : error instanceof UsageError
                    ? new ApiFailure(error.status, error.code, error.message)
                    : error instanceof DataRequestError
                      ? new ApiFailure(error.status, error.code, error.message, error.details)
                      : error instanceof DataExportError || error instanceof SupportAccessError
                        ? new ApiFailure(error.status, error.code, error.message, error.details)
                        : error instanceof PermissionError
                          ? new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnień do wykonania tej operacji")
                          : statusCode === 404
                            ? new ApiFailure(404, "NOT_FOUND", "Nie ma takiego zasobu")
                            : statusCode === 415 || errorCode === "FST_ERR_CTP_INVALID_MEDIA_TYPE"
                              ? new ApiFailure(422, "VALIDATION_FAILED", "Nieobsługiwany typ treści żądania")
                              : statusCode === 413
                                ? new ApiFailure(422, "VALIDATION_FAILED", "Treść żądania jest za duża")
                                : statusCode === 400
                                  ? new ApiFailure(422, "VALIDATION_FAILED", "Nieprawidłowa treść żądania")
                                  : new ApiFailure(500, "INTERNAL_ERROR", "Wewnętrzny błąd serwera");
    if (failure.status >= 500) request.log.error({ err: error }, "błąd Core API");
    const body: ApiResponse<null> = {
      data: null,
      meta: { requestId: request.id },
      error: { code: failure.code, message: failure.message, details: failure.details },
    };
    void reply.status(failure.status).header("Cache-Control", "no-store").send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    const body: ApiResponse<null> = {
      data: null,
      meta: { requestId: request.id },
      error: { code: "NOT_FOUND", message: "Nie ma takiego zasobu", details: [] },
    };
    void reply.status(404).send(body);
  });

  /** Kto pyta: token z nagłówka Authorization, a konto musi być aktywne w firmie. */
  async function caller(request: FastifyRequest): Promise<Caller> {
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) throw new ApiFailure(401, "UNAUTHENTICATED", "Brak tokenu dostępu");
    let claims;
    try {
      claims = await verifyToken(token);
    } catch {
      throw new ApiFailure(401, "UNAUTHENTICATED", "Token jest nieważny albo wygasł");
    }
    const account = await withOrganization(db, claims.org_id, (tx) =>
      tx.account.findUnique({
        where: { id: claims.sub },
        select: {
          status: true,
          employeeId: true,
          authzRevision: true,
          organization: { select: { ownerAccountId: true, status: true } },
        },
      }),
    );
    // Po zleceniu usunięcia firmy token wydany chwilę wcześniej już nie działa (ADR-0120)
    if (!account || account.employeeId !== claims.employee_id || account.organization.status === "DELETED") {
      throw new ApiFailure(401, "UNAUTHENTICATED", "Token jest nieważny albo wygasł");
    }
    if (account.status === "DEACTIVATED") throw new ApiFailure(401, "ACCOUNT_DEACTIVATED", "Konto jest wyłączone");
    if (account.status !== "ACTIVE") throw new ApiFailure(401, "UNAUTHENTICATED", "Konto nie jest aktywne");
    return {
      accountId: claims.sub,
      organizationId: claims.org_id,
      employeeId: claims.employee_id,
      isOwner: account.organization.ownerAccountId === claims.sub,
      authzRevision: account.authzRevision,
      clientId: claims.azp ?? null,
      tokenIssuedAt: claims.iat,
    };
  }

  function requireOwner(who: Caller): void {
    if (!who.isOwner) {
      throw new ApiFailure(403, "PERMISSION_DENIED", "Tę operację może wykonać tylko Owner firmy");
    }
  }

  function requireExportStorage(): ExportStorage {
    if (!exportStorage) {
      throw new ApiFailure(503, "INTERNAL_ERROR", "Magazyn plików jest niedostępny");
    }
    return exportStorage;
  }

  /** Klient maszynowy (OAuth 2.1 `client_credentials`): bez firmy i konta, z wymaganym zakresem. */
  async function machineCaller(request: FastifyRequest, requiredScope: string): Promise<MachineCaller> {
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) throw new ApiFailure(401, "UNAUTHENTICATED", "Brak tokenu dostępu");
    let claims: MachineTokenClaims;
    try {
      claims = await verifyMachineToken(token);
    } catch {
      throw new ApiFailure(401, "UNAUTHENTICATED", "Token jest nieważny albo wygasł");
    }
    const scopes = new Set(claims.scope.split(" ").filter(Boolean));
    if (!scopes.has(requiredScope)) {
      throw new ApiFailure(403, "PERMISSION_DENIED", "Token nie ma wymaganego zakresu uprawnień");
    }
    return { clientId: claims.client_id, scopes };
  }

  app.addHook("onSend", async (_request, reply) => {
    void reply.header("Cache-Control", "no-store");
  });

  type BearerPostRoute = RouteDefinition & { method: "POST"; auth: "bearer" };

  /**
   * Wspólna rejestracja operacji tworzących (`POST`) z katalogu `ROUTES`: uwierzytelnia konto,
   * obsługuje opcjonalny nagłówek `Idempotency-Key` w tej samej transakcji `withOrganization`
   * (blokada doradcza, wykrywanie konfliktu `409`, zapis odpowiedzi 2xx i odtwarzanie z
   * `Idempotency-Replayed: true`) oraz wysyła kopertę sukcesu. Opcjonalne `onCommit` uruchamia się
   * dopiero po zatwierdzeniu transakcji (nigdy przy wycofaniu ani odtworzeniu z `Idempotency-Key`).
   */
  function registerPostRoute<TData, TPrepared = undefined>(
    route: BearerPostRoute,
    execute: (ctx: { request: FastifyRequest; who: Caller; tx: Tx; now: Date; prepared: TPrepared }) => Promise<TData>,
    options?: {
      /** Krok wykonywany poza długą transakcją (np. zapytanie DNS); pomijany przy odtworzeniu `Idempotency-Key`. */
      prepare?: (ctx: { request: FastifyRequest; who: Caller; now: Date }) => Promise<TPrepared>;
      /** Krok po zatwierdzeniu transakcji (np. wybudzenie workera kolejki poczty); pomijany przy powtórce. */
      onCommit?: (ctx: { request: FastifyRequest; who: Caller }) => void | Promise<void>;
    },
  ): void {
    app.route({
      method: route.method,
      url: toFastifyPath(route.path),
      config: { idempotent: true },
      handler: async (request, reply) => {
        const who = await caller(request);
        const idempotencyKey = parseIdempotencyKeyHeader(extractIdempotencyKeyHeader(request));

        if (idempotencyKey === null) {
          const prepared = options?.prepare
            ? await options.prepare({ request, who, now: getNow() })
            : (undefined as TPrepared);
          const data = await withOrganization(db, who.organizationId, (tx) =>
            execute({ request, who, tx, now: getNow(), prepared }),
          );
          await options?.onCommit?.({ request, who });
          // Żadna obecna trasa POST nie zwraca 204, ale przy przyszłej 204 No Content nie wysyłamy ciała.
          if (route.successStatus === 204) {
            return reply.status(204).send();
          }
          return reply.status(route.successStatus).send(send(request, data));
        }

        const params =
          request.params && typeof request.params === "object"
            ? (request.params as Record<string, unknown>)
            : undefined;

        if (options?.prepare) {
          const requestHash = computeRequestHash(route.method, route.path, request.body, params);
          const existingReplay = await withOrganization(db, who.organizationId, async (tx) => {
            const existing = await tx.idempotencyKey.findUnique({
              where: {
                organizationId_principal_key: {
                  organizationId: who.organizationId,
                  principal: accountPrincipal(who.accountId),
                  key: idempotencyKey,
                },
              },
            });
            if (!existing || existing.expiresAt.getTime() <= getNow().getTime()) {
              return null;
            }
            if (existing.requestHash !== requestHash) {
              throw new IdempotencyError(
                409,
                "CONFLICT",
                "Ten klucz Idempotency-Key był już użyty z inną treścią żądania.",
              );
            }
            return { status: existing.responseStatus, body: existing.responseBody };
          });
          if (existingReplay) {
            void reply.header(IDEMPOTENCY_REPLAYED_HEADER, "true");
            if (existingReplay.status === 204) {
              return reply.status(204).send();
            }
            return reply.status(existingReplay.status).send(existingReplay.body);
          }
        }

        const prepared = options?.prepare
          ? await options.prepare({ request, who, now: getNow() })
          : (undefined as TPrepared);

        const outcome = await executeWithIdempotency({
          db,
          organizationId: who.organizationId,
          principal: accountPrincipal(who.accountId),
          key: idempotencyKey,
          method: route.method,
          pathTemplate: route.path,
          body: request.body,
          params,
          getNow,
          run: async (tx, now) => {
            const data = await execute({ request, who, tx, now, prepared });
            return {
              status: route.successStatus,
              body: route.successStatus === 204 ? null : send(request, data),
            };
          },
        });

        if (outcome.replayed) {
          void reply.header(IDEMPOTENCY_REPLAYED_HEADER, "true");
        } else {
          await options?.onCommit?.({ request, who });
        }
        // Żadna obecna trasa POST nie zwraca 204, ale przy przyszłej 204 No Content nie wysyłamy ciała.
        if (outcome.status === 204) {
          return reply.status(204).send();
        }
        return reply.status(outcome.status).send(outcome.body);
      },
    });
  }

  app.route({
    method: ROUTES.getHealth.method,
    url: toFastifyPath(ROUTES.getHealth.path),
    handler: async (request) => send(request, { status: "ok" } satisfies Health),
  });

  app.route({
    method: ROUTES.getOpenApi.method,
    url: toFastifyPath(ROUTES.getOpenApi.path),
    handler: async () => openApiDocument,
  });

  app.route({
    method: ROUTES.getMe.method,
    url: toFastifyPath(ROUTES.getMe.path),
    handler: async (request) => {
      const who = await caller(request);
      const now = new Date();
      const me = await withOrganization(db, who.organizationId, async (tx) => {
        const account = await tx.account.findUniqueOrThrow({
          where: { id: who.accountId },
          include: { employee: true, organization: true },
        });
        const isOwner = account.organization.ownerAccountId === account.id;
        // Przełącznik aplikacji (ADR-0118), ta sama reguła co „Twoje aplikacje” na stronie konta
        const apps = await accountApps(tx, { id: account.id, status: account.status, isOwner }, now);
        const serializedEmployee = serializeEmployee({
          ...account.employee,
          account: { id: account.id, status: account.status },
        });
        const organizationDefaultSchedule = serializeWorkSchedule(account.organization.defaultWorkSchedule);
        return {
          account: {
            id: account.id,
            email: account.email,
            status: account.status,
            isOwner,
          },
          employee: {
            ...serializedEmployee,
            effectiveWorkSchedule: effectiveWorkSchedule(serializedEmployee.workSchedule, organizationDefaultSchedule),
          },
          organization: {
            id: account.organization.id,
            name: account.organization.name,
            status: account.organization.status,
            timeZone: account.organization.timeZone,
            defaultWorkSchedule: organizationDefaultSchedule,
          },
          apps,
        } satisfies Me;
      });
      return send(request, me);
    },
  });

  app.route({
    method: ROUTES.getOrganization.method,
    url: toFastifyPath(ROUTES.getOrganization.path),
    handler: async (request) => {
      const who = await caller(request);
      const organization = await withOrganization(db, who.organizationId, (tx) =>
        getOrganizationForCaller(tx, who, domainOptions),
      );
      return send(request, organization);
    },
  });

  app.route({
    method: ROUTES.updateOrganization.method,
    url: toFastifyPath(ROUTES.updateOrganization.path),
    handler: async (request) => {
      const who = await caller(request);
      const body = parseInput(UpdateOrganization, request.body);
      const updated = await withOrganization(db, who.organizationId, (tx) =>
        updateOrganization(tx, request, who, body, domainOptions),
      );
      return send(request, updated);
    },
  });

  app.route({
    method: ROUTES.setOrganizationMfaRequirement.method,
    url: toFastifyPath(ROUTES.setOrganizationMfaRequirement.path),
    handler: async (request) => {
      const who = await caller(request);
      requireOwner(who);
      const body = parseInput(SetOrganizationMfaRequirement, request.body);
      const updated = await withOrganization(db, who.organizationId, async (tx) => {
        const organization = await tx.organization.findUniqueOrThrow({
          where: { id: who.organizationId },
          select: { ownerAccountId: true },
        });
        if (organization.ownerAccountId !== who.accountId) {
          throw new ApiFailure(403, "PERMISSION_DENIED", "Tę operację może wykonać tylko Owner firmy");
        }
        return setOrganizationMfaRequirement(tx, request, who, body, domainOptions);
      });
      return send(request, updated);
    },
  });

  registerPostRoute(ROUTES.addOrganizationDomain, async ({ request, who, tx, now }) => {
    const body = parseInput(CreateOrganizationDomain, request.body);
    return addOrganizationDomain(tx, request, who, body, now, domainOptions);
  });

  registerPostRoute<OrganizationDomain, PreparedDomainVerification>(
    ROUTES.verifyOrganizationDomain,
    async ({ request, who, tx, now, prepared }) =>
      commitVerifyOrganizationDomain(tx, request, who, prepared, now, domainOptions),
    {
      prepare: async ({ request, who, now }) => {
        const params = parseInput(DomainIdParams, request.params);
        const body = parseInput(VerifyOrganizationDomain, request.body === undefined ? {} : request.body);
        return prepareVerifyOrganizationDomain(db, who, params.domainId, body, now, domainOptions);
      },
    },
  );

  app.route({
    method: ROUTES.deleteOrganizationDomain.method,
    url: toFastifyPath(ROUTES.deleteOrganizationDomain.path),
    handler: async (request, reply) => {
      const who = await caller(request);
      const params = parseInput(DomainIdParams, request.params);
      await withOrganization(db, who.organizationId, (tx) =>
        deleteOrganizationDomain(tx, request, who, params.domainId),
      );
      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.setPrimaryOrganizationDomain.method,
    url: toFastifyPath(ROUTES.setPrimaryOrganizationDomain.path),
    handler: async (request) => {
      const who = await caller(request);
      const params = parseInput(DomainIdParams, request.params);
      const organization = await withOrganization(db, who.organizationId, (tx) =>
        setPrimaryOrganizationDomain(tx, request, who, params.domainId, domainOptions),
      );
      return send(request, organization);
    },
  });

  app.route({
    method: ROUTES.getOrganizationCalendar.method,
    url: toFastifyPath(ROUTES.getOrganizationCalendar.path),
    handler: async (request) => {
      const who = await caller(request);
      const query = parseInput(OrganizationCalendarQuery, request.query ?? {});
      const calendar = await withOrganization(db, who.organizationId, (tx) =>
        getOrganizationCalendar(tx, who.organizationId, query.year),
      );
      return send(request, calendar);
    },
  });

  app.route({
    method: ROUTES.getOrganizationUsage.method,
    url: toFastifyPath(ROUTES.getOrganizationUsage.path),
    handler: async (request) => {
      const who = await caller(request);
      const usage = await withOrganization(db, who.organizationId, async (tx) => {
        const snapshot = await loadPermissionSnapshot(tx, who);
        assertCorePermission(snapshot, CORE_PERMISSIONS.keys["organization.manage"], {});
        return getOrganizationUsage(tx, who.organizationId, usageLimits);
      });
      return send(request, usage);
    },
  });

  app.route({
    method: ROUTES.getBillingProfile.method,
    url: toFastifyPath(ROUTES.getBillingProfile.path),
    handler: async (request) => {
      const who = await caller(request);
      const profile = await withOrganization(db, who.organizationId, async (tx) => {
        assertCanReadBillingProfile(await loadPermissionSnapshot(tx, who));
        return getBillingProfile(tx, who.organizationId);
      });
      return send(request, profile);
    },
  });

  app.route({
    method: ROUTES.updateBillingProfile.method,
    url: toFastifyPath(ROUTES.updateBillingProfile.path),
    handler: async (request) => {
      const who = await caller(request);
      const body = parseInput(UpdateBillingProfile, request.body);
      const profile = await withOrganization(db, who.organizationId, async (tx) => {
        assertCorePermission(await loadPermissionSnapshot(tx, who), CORE_PERMISSIONS.keys["billing.manage"], {});
        return saveBillingProfile(tx, who.organizationId, body, (entry) => writeAudit(tx, request, who, entry));
      });
      return send(request, profile);
    },
  });

  const canReadInvoices = async (tx: Tx, who: Caller): Promise<void> =>
    assertCorePermission(await loadPermissionSnapshot(tx, who), CORE_PERMISSIONS.keys["billing.read"], {});

  app.route({
    method: ROUTES.listInvoices.method,
    url: toFastifyPath(ROUTES.listInvoices.path),
    handler: async (request) => {
      const who = await caller(request);
      const query = parsePageQuery(request.query);
      const rows = await withOrganization(db, who.organizationId, async (tx) => {
        await canReadInvoices(tx, who);
        const { organizationId } = who;
        return listInvoices(tx, { organizationId, afterId: query.afterId, take: query.limit + 1, now: getNow() });
      });
      const { items, nextCursor } = paginateRows(rows, query.limit);
      return sendList(request, items, nextCursor);
    },
  });

  app.route({
    method: ROUTES.getInvoice.method,
    url: toFastifyPath(ROUTES.getInvoice.path),
    handler: async (request) => {
      const who = await caller(request);
      const { invoiceId } = parseInput(InvoiceIdParams, request.params);
      const invoice = await withOrganization(db, who.organizationId, async (tx) => {
        await canReadInvoices(tx, who);
        return getInvoice(tx, who.organizationId, invoiceId, getNow());
      });
      return send(request, invoice);
    },
  });

  // Bez registerPostRoute: krótkotrwały adres pobrania nie może trafić do idempotency_keys.
  app.route({
    method: ROUTES.createInvoiceDownload.method,
    url: toFastifyPath(ROUTES.createInvoiceDownload.path),
    handler: async (request) => {
      const who = await caller(request);
      const { organizationId } = who;
      const { invoiceId, file } = parseInput(InvoiceFileParams, request.params);
      await withOrganization(db, organizationId, (tx) => canReadInvoices(tx, who));
      const storage = requireExportStorage();
      return send(request, await createInvoiceDownload(db, storage, { organizationId, invoiceId, file }));
    },
  });

  registerPostRoute(ROUTES.createOrganizationDayOff, async ({ request, who, tx }) => {
    const body = parseInput(CreateOrganizationDayOff, request.body);
    return createOrganizationDayOff(tx, request, who, body);
  });

  app.route({
    method: ROUTES.deleteOrganizationDayOff.method,
    url: toFastifyPath(ROUTES.deleteOrganizationDayOff.path),
    handler: async (request, reply) => {
      const who = await caller(request);
      const params = parseInput(DayOffIdParams, request.params);
      await withOrganization(db, who.organizationId, (tx) =>
        deleteOrganizationDayOff(tx, request, who, params.dayOffId),
      );
      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.transferOrganizationOwner.method,
    url: toFastifyPath(ROUTES.transferOrganizationOwner.path),
    handler: async (request) => {
      const who = await caller(request);
      requireOwner(who);
      const body = parseInput(TransferOrganizationOwner, request.body);
      const result = await withOrganization(db, who.organizationId, async (tx) => {
        const org = await tx.organization.findUniqueOrThrow({
          where: { id: who.organizationId },
          select: { ownerAccountId: true },
        });
        if (org.ownerAccountId !== who.accountId) {
          throw new ApiFailure(403, "PERMISSION_DENIED", "Tę operację może wykonać tylko Owner firmy");
        }
        const target = await tx.account.findUnique({
          where: { id: body.accountId },
          select: { id: true, status: true },
        });
        if (!target) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono konta");
        }
        if (target.id === who.accountId) {
          throw new ApiFailure(409, "CONFLICT", "To konto jest już Ownerem firmy");
        }
        if (target.status !== "ACTIVE") {
          throw new ApiFailure(409, "CONFLICT", "Ownerem firmy może zostać wyłącznie aktywne konto");
        }
        await tx.organization.update({
          where: { id: who.organizationId },
          data: { ownerAccountId: target.id },
        });
        await bumpAuthzRevisions(tx, who.organizationId, { id: { in: [who.accountId, target.id] } });
        await writeAudit(tx, request, who, {
          action: "organization.owner.transferred",
          resourceType: "organization",
          resourceId: who.organizationId,
          metadata: { from: who.accountId, to: target.id },
        });
        return { ownerAccountId: target.id } satisfies OrganizationOwner;
      });
      return send(request, result);
    },
  });

  app.route({
    method: ROUTES.listEmployees.method,
    url: toFastifyPath(ROUTES.listEmployees.path),
    handler: async (request) => {
      const who = await caller(request);
      const page = parsePageQuery(request.query);
      const { employees, nextCursor } = await withOrganization(db, who.organizationId, async (tx) => {
        const rows = await tx.employee.findMany({
          ...(page.afterId ? { where: { id: { gt: page.afterId } } } : {}),
          include: {
            account: { select: { id: true, status: true } },
            unitMemberships: { select: { unitId: true } },
          },
          orderBy: { id: "asc" },
          take: page.limit + 1,
        });
        const { items, nextCursor } = paginateRows(rows, page.limit);
        const mfa = await employeeMfaStates(tx, who, items);
        return {
          employees: items.map((employee) => serializeEmployee(employee, mfa.get(employee.id) ?? null)),
          nextCursor,
        };
      });
      return sendList(request, employees, nextCursor);
    },
  });

  registerPostRoute(ROUTES.createEmployee, async ({ request, who, tx }) => {
    const body = parseInput(CreateEmployee, request.body);
    const snapshot = await loadPermissionSnapshot(tx, who);
    assertCorePermission(snapshot, CORE_PERMISSIONS.keys["employees.manage"], {});
    const normalizedWorkEmail =
      body.workEmail !== undefined ? await validateOrganizationWorkEmail(tx, who.organizationId, body.workEmail) : null;
    const created = await tx.employee.create({
      data: {
        id: uuidv7(),
        organizationId: who.organizationId,
        firstName: body.firstName,
        lastName: body.lastName,
        workEmail: normalizedWorkEmail,
        jobTitle: body.jobTitle ?? null,
      },
    });
    await emitCoreEvent(
      tx,
      organizationEmployeeCreated,
      {
        organizationId: who.organizationId,
        resourceType: "employee",
        resourceId: created.id,
        resourceVersion: created.version,
      },
      { status: created.status, changed: [] },
    );
    await writeAudit(tx, request, who, {
      action: "employee.created",
      resourceType: "employee",
      resourceId: created.id,
      metadata: {},
    });
    return serializeEmployee({ ...created, account: null });
  });

  type EmployeeChangedField = "firstName" | "lastName" | "workEmail" | "jobTitle" | "workSchedule" | "status";

  /**
   * Wspólna zmiana pracownika dla Portalu (token osoby, `core.employees.manage`) i produktu kadrowego
   * (`core:employees.sync`, ADR-0106): walidacja, zapis z wersją zasobu, zdarzenie `organization.employee.updated`
   * i nazwa konta logowania. `authorize` sprawdza dostęp, gdy wiadomo już, że pracownik istnieje; `audit` zapisuje
   * wpis dziennika tylko przy faktycznej zmianie.
   */
  async function updateEmployeeRecord(
    tx: Tx,
    organizationId: string,
    employeeId: string,
    body: UpdateEmployee & { status?: "ACTIVE" | "FORMER" },
    hooks: {
      authorize: () => Promise<void>;
      audit: (employeeId: string, fields: EmployeeChangedField[]) => Promise<void>;
    },
  ) {
    await lockEmployee(tx, employeeId);
    const employee = await tx.employee.findUnique({
      where: { id: employeeId },
      include: { account: { select: { id: true, status: true, normalizedEmail: true } } },
    });
    if (!employee) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono pracownika");

    await hooks.authorize();

    if (employee.status === "ANONYMIZED") {
      throw new ApiFailure(409, "CONFLICT", "Nie można edytować zanonimizowanego pracownika");
    }

    let nextWorkEmail = employee.workEmail;
    if (body.workEmail !== undefined) {
      if (employee.account !== null) {
        const accountNormalized = normalizeEmail(employee.account.normalizedEmail);
        if (body.workEmail === null || normalizeEmail(body.workEmail) !== accountNormalized) {
          throw new ApiFailure(
            409,
            "CONFLICT",
            "Nie można zmienić służbowego adresu e-mail pracownika powiązanego z kontem logowania",
          );
        }
        nextWorkEmail = accountNormalized;
      } else if (body.workEmail === null) {
        nextWorkEmail = null;
      } else {
        nextWorkEmail = await validateOrganizationWorkEmail(tx, organizationId, body.workEmail, employee.id);
      }
    }

    const nextFirstName = body.firstName ?? employee.firstName;
    const nextLastName = body.lastName ?? employee.lastName;
    const nextJobTitle = body.jobTitle !== undefined ? body.jobTitle : employee.jobTitle;
    const nextStatus = body.status ?? employee.status;
    const currentWorkSchedule = serializeWorkSchedule(employee.workSchedule);
    const nextWorkSchedule = body.workSchedule !== undefined ? body.workSchedule : currentWorkSchedule;
    const workScheduleChanged = !workScheduleEquals(currentWorkSchedule, nextWorkSchedule);

    const changedFields: EmployeeChangedField[] = [];
    if (nextFirstName !== employee.firstName) changedFields.push("firstName");
    if (nextLastName !== employee.lastName) changedFields.push("lastName");
    if (nextWorkEmail !== employee.workEmail) changedFields.push("workEmail");
    if (nextJobTitle !== employee.jobTitle) changedFields.push("jobTitle");
    if (workScheduleChanged) changedFields.push("workSchedule");
    if (nextStatus !== employee.status) changedFields.push("status");

    if (changedFields.length === 0) {
      return serializeEmployee(employee);
    }

    const saved = await tx.employee.update({
      where: { id: employee.id },
      data: {
        ...(nextFirstName !== employee.firstName ? { firstName: nextFirstName } : {}),
        ...(nextLastName !== employee.lastName ? { lastName: nextLastName } : {}),
        ...(nextWorkEmail !== employee.workEmail ? { workEmail: nextWorkEmail } : {}),
        ...(nextJobTitle !== employee.jobTitle ? { jobTitle: nextJobTitle } : {}),
        ...(workScheduleChanged ? { workSchedule: nextWorkSchedule === null ? Prisma.DbNull : nextWorkSchedule } : {}),
        ...(nextStatus !== employee.status ? { status: nextStatus } : {}),
        version: { increment: 1 },
      },
      include: { account: { select: { id: true, status: true } } },
    });

    await emitCoreEvent(
      tx,
      organizationEmployeeUpdated,
      { organizationId, resourceType: "employee", resourceId: saved.id, resourceVersion: saved.version },
      { status: saved.status, changed: changedFields },
    );

    const nameChanged = nextFirstName !== employee.firstName || nextLastName !== employee.lastName;
    if (employee.account !== null && nameChanged) {
      await tx.authUser.update({
        where: { id: employee.account.id },
        data: { name: `${nextFirstName} ${nextLastName}` },
      });
    }

    await hooks.audit(saved.id, changedFields);
    return serializeEmployee(saved);
  }

  app.route({
    method: ROUTES.updateEmployee.method,
    url: toFastifyPath(ROUTES.updateEmployee.path),
    handler: async (request) => {
      const who = await caller(request);
      const params = parseInput(EmployeeIdParams, request.params);
      const body = parseInput(UpdateEmployee, request.body);

      const updated = await withOrganization(db, who.organizationId, (tx) =>
        updateEmployeeRecord(tx, who.organizationId, params.employeeId, body, {
          authorize: async () => {
            const snapshot = await loadPermissionSnapshot(tx, who);
            assertCorePermission(snapshot, CORE_PERMISSIONS.keys["employees.manage"], {});
          },
          audit: (employeeId, fields) =>
            writeAudit(tx, request, who, {
              action: "employee.updated",
              resourceType: "employee",
              resourceId: employeeId,
              metadata: { fields },
            }),
        }),
      );

      return send(request, updated);
    },
  });

  /**
   * Wspólne sprawdzenie pracownika, uprawnienia `core.employees.manage` (zakres `ORGANIZATION` albo Owner)
   * oraz blokady doradczej konta dla wyłączenia i przywrócenia logowania pracownika.
   */
  async function loadManageableEmployeeAccount(
    tx: Tx,
    who: Caller,
    employeeId: string,
    action: "deactivate" | "reactivate",
  ) {
    await lockEmployee(tx, employeeId);
    const employee = await tx.employee.findUnique({
      where: { id: employeeId },
      include: { account: { select: { id: true, status: true } } },
    });
    if (!employee) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono pracownika");

    const snapshot = await loadPermissionSnapshot(tx, who);
    assertCorePermission(snapshot, CORE_PERMISSIONS.keys["employees.manage"], {});

    if (employee.status === "ANONYMIZED") {
      throw new ApiFailure(409, "CONFLICT", "Nie można zmienić statusu konta zanonimizowanego pracownika");
    }
    if (employee.account === null) {
      throw new ApiFailure(409, "CONFLICT", "Pracownik nie ma konta do logowania");
    }

    await lockAccount(tx, employee.account.id);

    const [account, organization] = await Promise.all([
      tx.account.findUniqueOrThrow({
        where: { id: employee.account.id },
        select: { id: true, status: true },
      }),
      tx.organization.findUniqueOrThrow({
        where: { id: who.organizationId },
        select: { ownerAccountId: true },
      }),
    ]);

    if (account.id === organization.ownerAccountId) {
      throw new ApiFailure(
        409,
        "CONFLICT",
        action === "deactivate"
          ? "Nie można wyłączyć konta Ownera firmy"
          : "Nie można zmienić statusu konta Ownera firmy",
      );
    }
    if (account.id === who.accountId) {
      throw new ApiFailure(
        409,
        "CONFLICT",
        action === "deactivate" ? "Nie można wyłączyć własnego konta" : "Nie można zmienić statusu własnego konta",
      );
    }
    if (account.status === "INVITED") {
      throw new ApiFailure(
        409,
        "CONFLICT",
        action === "deactivate"
          ? "Nie można wyłączyć konta z oczekującym zaproszeniem"
          : "Nie można przywrócić konta z oczekującym zaproszeniem",
      );
    }

    return { employee, account };
  }

  registerPostRoute(ROUTES.deactivateEmployee, async ({ request, who, tx, now }) => {
    const params = parseInput(EmployeeIdParams, request.params);
    const { employee, account } = await loadManageableEmployeeAccount(tx, who, params.employeeId, "deactivate");

    if (account.status === "DEACTIVATED") {
      return serializeEmployee({ ...employee, account });
    }

    const updatedAccount = await tx.account.update({
      where: { id: account.id },
      data: { status: "DEACTIVATED", deactivatedAt: now },
      select: { id: true, status: true },
    });
    const revoked = await revokeUserAuthTokens(tx, account.id);
    await tx.invitation.updateMany({
      where: { accountId: account.id, status: "PENDING" },
      data: { status: "REVOKED" },
    });
    const [deactivatedRevision] = await bumpAuthzRevisions(tx, who.organizationId, { id: account.id });
    if (deactivatedRevision) {
      await emitCoreEvent(
        tx,
        organizationAccountDeactivated,
        {
          organizationId: who.organizationId,
          resourceType: "account",
          resourceId: account.id,
          resourceVersion: deactivatedRevision.authzRevision,
        },
        { employeeId: employee.id, authzRevision: deactivatedRevision.authzRevision },
      );
    }
    await writeAudit(tx, request, who, {
      action: "account.deactivated",
      resourceType: "account",
      resourceId: account.id,
      metadata: {
        employeeId: employee.id,
        revokedSessions: revoked.sessions,
        revokedOAuthRefreshes: revoked.refreshTokens,
        revokedOAuthAccesses: revoked.accessTokens,
      },
    });

    return serializeEmployee({ ...employee, account: updatedAccount });
  });

  registerPostRoute(ROUTES.reactivateEmployee, async ({ request, who, tx }) => {
    const params = parseInput(EmployeeIdParams, request.params);
    const { employee, account } = await loadManageableEmployeeAccount(tx, who, params.employeeId, "reactivate");

    if (account.status === "ACTIVE") {
      return serializeEmployee({ ...employee, account });
    }

    const updatedAccount = await tx.account.update({
      where: { id: account.id },
      data: { status: "ACTIVE", deactivatedAt: null },
      select: { id: true, status: true },
    });
    const [reactivatedRevision] = await bumpAuthzRevisions(tx, who.organizationId, { id: account.id });
    if (reactivatedRevision) {
      await emitCoreEvent(
        tx,
        organizationAccountReactivated,
        {
          organizationId: who.organizationId,
          resourceType: "account",
          resourceId: account.id,
          resourceVersion: reactivatedRevision.authzRevision,
        },
        { employeeId: employee.id, authzRevision: reactivatedRevision.authzRevision },
      );
    }
    await writeAudit(tx, request, who, {
      action: "account.reactivated",
      resourceType: "account",
      resourceId: account.id,
      metadata: { employeeId: employee.id },
    });

    return serializeEmployee({ ...employee, account: updatedAccount });
  });

  registerPostRoute(ROUTES.anonymizeEmployee, async ({ request, who, tx, now }) => {
    const params = parseInput(EmployeeIdParams, request.params);
    const body = parseInput(AnonymizeEmployee, request.body);
    return anonymizeEmployee(
      tx,
      {
        organizationId: who.organizationId,
        employeeId: params.employeeId,
        confirmName: body.confirmName,
        now,
      },
      {
        authorize: async () => {
          const snapshot = await loadPermissionSnapshot(tx, who);
          assertCorePermission(snapshot, CORE_PERMISSIONS.keys["employees.manage"], {});
        },
        lockAccount: (accountId) => lockAccount(tx, accountId),
        audit: ({ requestId, products }) =>
          writeAudit(tx, request, who, {
            action: "employee.anonymized",
            resourceType: "employee",
            resourceId: params.employeeId,
            metadata: { requestId, products },
          }),
      },
    );
  });

  app.route({
    method: ROUTES.listDataRequests.method,
    url: toFastifyPath(ROUTES.listDataRequests.path),
    handler: async (request) => {
      const who = await caller(request);
      const page = parsePageQuery(request.query, ListDataRequestsFilter);
      const { items, nextCursor } = await withOrganization(db, who.organizationId, async (tx) => {
        const snapshot = await loadPermissionSnapshot(tx, who);
        assertCorePermission(snapshot, CORE_PERMISSIONS.keys["employees.manage"], {});
        const rows = await listDataRequests(tx, {
          employeeId: page.employeeId,
          afterId: page.afterId,
          take: page.limit + 1,
        });
        return paginateRows(rows, page.limit);
      });
      return sendList(request, items, nextCursor);
    },
  });

  app.route({
    method: ROUTES.completeProductDataRequest.method,
    url: toFastifyPath(ROUTES.completeProductDataRequest.path),
    handler: async (request) => {
      const machine = await machineCaller(request, DATA_REQUESTS_WRITE_SCOPE);
      const params = parseInput(OrganizationProductParams.extend({ requestId: z.uuid() }), request.params);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może potwierdzać zleceń wskazanego produktu",
      );
      const body = parseInput(CompleteDataRequest, request.body);
      const completed = await withOrganization(db, params.organizationId, (tx) =>
        completeDataRequestPart(
          tx,
          { requestId: params.requestId, productId: product.id, body, now: getNow() },
          {
            audit: async ({ kind, employeeId, body: { retention } }) => {
              await writeProductAudit(tx, {
                organizationId: params.organizationId,
                productId: product.id,
                actorAccountId: null,
                action:
                  kind === "ORGANIZATION_DELETION"
                    ? "organization.data_deletion.product_completed"
                    : "data_request.product_completed",
                resourceType: "data_request",
                resourceId: params.requestId,
                metadata: {
                  ...(employeeId ? { employeeId } : {}),
                  ...(retention ? { retentionReason: retention.reason, retainedUntil: retention.until } : {}),
                },
                requestId: request.id,
              });
            },
          },
        ),
      );
      return send(request, completed);
    },
  });

  // Bez registerPostRoute: operacja rezerwuje kolejne otwarte zlecenie ponad granicą firm.
  app.route({
    method: ROUTES.claimProductDataDeletion.method,
    url: toFastifyPath(ROUTES.claimProductDataDeletion.path),
    handler: async (request) => {
      const machine = await machineCaller(request, DATA_REQUESTS_WRITE_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może pobierać zleceń wskazanego produktu",
      );
      return send(request, await claimDataDeletion(db, product.id));
    },
  });

  registerPostRoute(
    ROUTES.createSupportAccessGrant,
    async ({ request, who, tx, now }) => {
      requireOwner(who);
      const body = parseInput(CreateSupportAccessGrant, request.body);
      return createSupportAccessGrant(
        tx,
        {
          ...body,
          organizationId: who.organizationId,
          accountId: who.accountId,
          now: customNow ? now : undefined,
        },
        {
          audit: ({ grantId, products, expiresAt }) =>
            writeAudit(tx, request, who, {
              action: "support_access.granted",
              resourceType: SUPPORT_ACCESS_RESOURCE_TYPE,
              resourceId: grantId,
              metadata: { products, expiresAt },
              supportAccessGrantId: grantId,
            }),
        },
      );
    },
    { onCommit: () => mailOutboxWorker?.wake() },
  );

  app.route({
    method: ROUTES.listSupportAccessGrants.method,
    url: toFastifyPath(ROUTES.listSupportAccessGrants.path),
    handler: async (request) => {
      const who = await caller(request);
      requireOwner(who);
      const page = parsePageQuery(request.query);
      const { items, nextCursor } = await withOrganization(db, who.organizationId, async (tx) => {
        const rows = await listSupportAccessGrants(tx, {
          afterId: page.afterId,
          take: page.limit + 1,
          now: customNow?.(),
        });
        return paginateRows(rows, page.limit);
      });
      return sendList(request, items, nextCursor);
    },
  });

  app.route({
    method: ROUTES.revokeSupportAccessGrant.method,
    url: toFastifyPath(ROUTES.revokeSupportAccessGrant.path),
    handler: async (request, reply) => {
      const who = await caller(request);
      requireOwner(who);
      const { grantId } = parseInput(SupportAccessGrantIdParams, request.params);
      await withOrganization(db, who.organizationId, (tx) =>
        revokeSupportAccessGrant(
          tx,
          { organizationId: who.organizationId, grantId, by: { accountId: who.accountId }, now: customNow?.() },
          {
            audit: () =>
              writeAudit(tx, request, who, {
                action: "support_access.revoked",
                resourceType: SUPPORT_ACCESS_RESOURCE_TYPE,
                resourceId: grantId,
                supportAccessGrantId: grantId,
              }),
          },
        ),
      );
      return reply.status(204).send();
    },
  });

  registerPostRoute(
    ROUTES.createDataExport,
    async ({ request, who, tx, now }) => {
      requireOwner(who);
      return createDataExport(
        tx,
        { organizationId: who.organizationId, requestedByAccountId: who.accountId, now: customNow ? now : undefined },
        {
          audit: ({ exportId, products }) =>
            writeAudit(tx, request, who, {
              action: "organization.data_export.requested",
              resourceType: "data_export",
              resourceId: exportId,
              metadata: { products },
            }),
        },
      );
    },
    { onCommit: () => coreDataExports?.wake() },
  );

  app.route({
    method: ROUTES.listDataExports.method,
    url: toFastifyPath(ROUTES.listDataExports.path),
    handler: async (request) => {
      const who = await caller(request);
      requireOwner(who);
      const page = parsePageQuery(request.query);
      const { items, nextCursor } = await withOrganization(db, who.organizationId, async (tx) => {
        const rows = await listDataExports(tx, { afterId: page.afterId, take: page.limit + 1 });
        return paginateRows(rows, page.limit);
      });
      return sendList(request, items, nextCursor);
    },
  });

  // Bez registerPostRoute: krótkotrwały adres pobrania nie może trafić do idempotency_keys.
  app.route({
    method: ROUTES.createDataExportDownload.method,
    url: toFastifyPath(ROUTES.createDataExportDownload.path),
    handler: async (request) => {
      const who = await caller(request);
      requireOwner(who);
      const params = parseInput(z.object({ exportId: z.uuid(), fileId: z.uuid() }), request.params);
      const download = await createDataExportDownload(
        db,
        requireExportStorage(),
        {
          organizationId: who.organizationId,
          exportId: params.exportId,
          fileId: params.fileId,
          now: customNow ? getNow() : undefined,
        },
        {
          audit: (tx, { fileId, fileName, product }) =>
            writeAudit(tx, request, who, {
              action: "organization.data_export.downloaded",
              resourceType: "data_export",
              resourceId: params.exportId,
              metadata: { fileId, fileName, product },
            }),
        },
      );
      return send(request, download);
    },
  });

  // Bez registerPostRoute: operacja rezerwuje kolejną otwartą część ponad granicą firm.
  app.route({
    method: ROUTES.claimProductDataExport.method,
    url: toFastifyPath(ROUTES.claimProductDataExport.path),
    handler: async (request) => {
      const machine = await machineCaller(request, DATA_REQUESTS_WRITE_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może pobierać eksportów wskazanego produktu",
      );
      const claimed = await claimDataExport(db, product.id);
      return send(
        request,
        claimed
          ? {
              organizationId: claimed.organizationId,
              organizationName: claimed.organizationName,
              exportId: claimed.exportId,
              attempt: claimed.attempt,
              leaseUntil: claimed.leaseUntil,
            }
          : null,
      );
    },
  });

  // Bez registerPostRoute: zwraca wygasający adres wysyłki i numeruje nowy plik w bieżącej próbie.
  app.route({
    method: ROUTES.createProductDataExportFile.method,
    url: toFastifyPath(ROUTES.createProductDataExportFile.path),
    handler: async (request, reply) => {
      const machine = await machineCaller(request, DATA_REQUESTS_WRITE_SCOPE);
      const params = parseInput(OrganizationProductParams.extend({ exportId: z.uuid() }), request.params);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może dodawać plików do eksportu wskazanego produktu",
      );
      const body = parseInput(CreateDataExportFile, request.body);
      const upload = await addDataExportPartFile(db, requireExportStorage(), {
        organizationId: params.organizationId,
        exportId: params.exportId,
        productId: product.id,
        attempt: body.attempt,
        sizeBytes: body.sizeBytes,
        now: customNow ? getNow() : undefined,
      });
      return reply.status(201).send(send(request, upload));
    },
  });

  app.route({
    method: ROUTES.completeProductDataExport.method,
    url: toFastifyPath(ROUTES.completeProductDataExport.path),
    handler: async (request) => {
      const machine = await machineCaller(request, DATA_REQUESTS_WRITE_SCOPE);
      const params = parseInput(OrganizationProductParams.extend({ exportId: z.uuid() }), request.params);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może potwierdzać eksportu wskazanego produktu",
      );
      const body = parseInput(CompleteDataExportPart, request.body);
      const completed = await completeDataExportPart(
        db,
        requireExportStorage(),
        {
          organizationId: params.organizationId,
          exportId: params.exportId,
          productId: product.id,
          attempt: body.attempt,
          now: customNow ? getNow() : undefined,
        },
        {
          audit: async (tx, { fileCount }) => {
            await writeProductAudit(tx, {
              organizationId: params.organizationId,
              productId: product.id,
              actorAccountId: null,
              action: "organization.data_export.product_completed",
              resourceType: "data_export",
              resourceId: params.exportId,
              metadata: { fileCount },
              requestId: request.id,
            });
          },
        },
      );
      if (completed.mailQueued) mailOutboxWorker?.wake();
      return send(request, { completedAt: completed.completedAt });
    },
  });

  /**
   * Stan MFA pracowników strony listy (ADR-0117): tylko tych z kontem, którymi wywołujący może zarządzać
   * (Owner albo `core.employees.manage` w ich zakresie). Dwa zapytania na stronę, bez zapytań na wiersz.
   */
  async function employeeMfaStates(
    tx: Tx,
    who: Caller,
    employees: readonly { id: string; account: { id: string } | null; unitMemberships: { unitId: string }[] }[],
  ): Promise<Map<string, EmployeeMfa>> {
    const states = new Map<string, EmployeeMfa>();
    if (!employees.some((employee) => employee.account !== null)) return states;
    const snapshot = await loadPermissionSnapshot(tx, who);
    const manageable = employees.filter(
      (employee) =>
        employee.account !== null &&
        canManageEmployeeInUnits(
          snapshot,
          employee.unitMemberships.map((membership) => membership.unitId),
        ),
    );
    const accountIds = manageable.map((employee) => employee.account!.id);
    if (accountIds.length === 0) return states;
    const [users, required] = await Promise.all([
      tx.authUser.findMany({ where: { id: { in: accountIds } }, select: { id: true, twoFactorEnabled: true } }),
      mfaRequiredAccountIds(tx, who.organizationId, accountIds, getNow()),
    ]);
    const enabled = new Map(users.map((user) => [user.id, user.twoFactorEnabled]));
    for (const employee of manageable) {
      const accountId = employee.account!.id;
      states.set(employee.id, { enabled: enabled.get(accountId) === true, required: required.has(accountId) });
    }
    return states;
  }

  /** Wiadomości do wysłania po zatwierdzeniu transakcji resetu MFA (nie wysyłamy, gdy transakcja się wycofa). */
  const mfaResetMails = new WeakMap<FastifyRequest, OutgoingMail>();

  registerPostRoute(
    ROUTES.resetEmployeeMfa,
    async ({ request, who, tx, now }) => {
      const params = parseInput(EmployeeIdParams, request.params);
      const employee = await tx.employee.findUnique({
        where: { id: params.employeeId },
        include: {
          account: { select: { id: true, status: true } },
          unitMemberships: { select: { unitId: true } },
        },
      });
      if (!employee) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono pracownika");

      const snapshot = await loadPermissionSnapshot(tx, who);
      assertCanManageEmployeeInUnits(
        snapshot,
        employee.unitMemberships.map((membership) => membership.unitId),
      );

      if (employee.status === "ANONYMIZED") {
        throw new ApiFailure(409, "CONFLICT", "Nie można zresetować MFA zanonimizowanego pracownika");
      }
      if (employee.account === null) {
        throw new ApiFailure(409, "CONFLICT", "Pracownik nie ma konta do logowania");
      }

      await lockAccount(tx, employee.account.id);
      const [account, organization, user] = await Promise.all([
        tx.account.findUniqueOrThrow({ where: { id: employee.account.id }, select: { id: true, status: true } }),
        tx.organization.findUniqueOrThrow({
          where: { id: who.organizationId },
          select: { name: true, ownerAccountId: true },
        }),
        tx.authUser.findUniqueOrThrow({ where: { id: employee.account.id }, select: { email: true } }),
      ]);
      if (account.id === organization.ownerAccountId) {
        throw new ApiFailure(
          409,
          "CONFLICT",
          "Nie można zresetować MFA Ownera firmy. Zrobi to zespół Monorise po sprawdzeniu tożsamości.",
        );
      }
      if (account.id === who.accountId) {
        throw new ApiFailure(409, "CONFLICT", "Nie można zresetować własnego MFA. Zmień metody na stronie konta.");
      }
      if (account.status === "INVITED") {
        throw new ApiFailure(409, "CONFLICT", "Konto z oczekującym zaproszeniem nie ma jeszcze MFA");
      }

      const reset = await resetAccountMfa(tx, account.id);
      await writeAudit(tx, request, who, {
        action: "account.mfa.reset",
        resourceType: "account",
        resourceId: account.id,
        metadata: { employeeId: employee.id, ...mfaResetAuditMetadata(reset) },
      });
      mfaResetMails.set(request, mfaResetMail(user.email, organization.name));

      const required = (await mfaRequiredAccountIds(tx, who.organizationId, [account.id], now)).has(account.id);
      return serializeEmployee({ ...employee, account }, { enabled: false, required });
    },
    {
      onCommit: ({ request }) => {
        const mail = mfaResetMails.get(request);
        if (!mail) return;
        mfaResetMails.delete(request);
        void sendMail(mail).catch((error: unknown) => {
          request.log.error(`[api:mail:mfa-reset] Nie udało się wysłać wiadomości: ${formatMailError(error)}`);
        });
      },
    },
  );

  function invitationActorFromRequest(request: FastifyRequest, who: Caller): InvitationActor {
    const header = request.headers["user-agent"];
    return {
      type: "ACCOUNT",
      accountId: who.accountId,
      ipAddress: request.ip || null,
      userAgent: typeof header === "string" && header.length > 0 ? header : null,
      requestId: request.id,
    };
  }

  app.route({
    method: ROUTES.listInvitations.method,
    url: toFastifyPath(ROUTES.listInvitations.path),
    handler: async (request) => {
      const who = await caller(request);
      const page = parsePageQuery(request.query, ListInvitationsFilter);
      const currentTime = getNow();

      const statusWhere =
        page.status === "PENDING"
          ? { status: "PENDING" as const, expiresAt: { gt: currentTime } }
          : page.status === "EXPIRED"
            ? {
                OR: [{ status: "EXPIRED" as const }, { status: "PENDING" as const, expiresAt: { lte: currentTime } }],
              }
            : page.status !== undefined
              ? { status: page.status }
              : {};

      const where = {
        ...statusWhere,
        ...(page.afterId ? { id: { gt: page.afterId } } : {}),
      };

      const rows = await withOrganization(db, who.organizationId, async (tx) => {
        const snapshot = await loadPermissionSnapshot(tx, who);
        assertCorePermission(snapshot, CORE_PERMISSIONS.keys["employees.manage"], {});
        return tx.invitation.findMany({
          ...(Object.keys(where).length > 0 ? { where } : {}),
          include: {
            account: { select: { employeeId: true } },
            mailOutbox: {
              select: MAIL_OUTBOX_DELIVERY_SELECT,
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              take: 1,
            },
          },
          orderBy: { id: "asc" },
          take: page.limit + 1,
        });
      });

      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(
        request,
        items.map((item) => serializeInvitation(item, currentTime)),
        nextCursor,
      );
    },
  });

  registerPostRoute(
    ROUTES.createInvitation,
    async ({ request, who, tx, now }) => {
      const body = parseInput(CreateInvitation, request.body);
      const snapshot = await loadPermissionSnapshot(tx, who);
      assertCorePermission(snapshot, CORE_PERMISSIONS.keys["employees.manage"], {});
      const unitIds = [...new Set(body.unitIds ?? [])];
      const apps = [...new Set(body.apps ?? [])];
      const roleAssignments = body.roleAssignments ?? [];

      // Zaproszenie z ustawieniami (ADR-0118): każda sekcja wymaga tego samego uprawnienia co osobna operacja.
      // Sprawdzamy członkostwa przed zapisem, żeby brak uprawnień nie zostawiał pracy do wycofania.
      if (unitIds.length > 0) {
        await lockOrganizationUnits(tx, who.organizationId);
        await inInvitationSection("unitIds", async () => {
          for (const unitId of unitIds) {
            await assertUnitExists(tx, unitId, "Nie znaleziono jednostki organizacyjnej");
            assertCorePermission(snapshot, CORE_PERMISSIONS.keys["structure.manage"], { unitIds: [unitId] });
          }
        });
      }
      for (const assignment of roleAssignments) {
        await lockRole(tx, assignment.roleId);
      }

      const result = await createInvitation(tx, {
        organizationId: who.organizationId,
        email: body.email,
        firstName: body.firstName,
        lastName: body.lastName,
        employeeId: body.employeeId,
        workSchedule: body.workSchedule,
        invitedBy: who.accountId,
        actor: invitationActorFromRequest(request, who),
        now: customNow ? now : undefined,
      });
      const { accountId, employeeId } = result.invitation;

      await inInvitationSection("unitIds", async () => {
        for (const unitId of unitIds) {
          await upsertUnitMembership(tx, request, who, { unitId, employeeId, role: "MEMBER" });
        }
      });
      await inInvitationSection("apps", async () => {
        for (const product of apps) {
          await grantAppAccessFor(tx, request, who, snapshot, now, { accountId, product });
        }
      });
      await inInvitationSection("roleAssignments", async () => {
        for (const assignment of roleAssignments) {
          await createRoleAssignmentFor(tx, request, who, snapshot, { accountId, ...assignment });
        }
      });
      return result.invitation;
    },
    {
      onCommit: () => {
        mailOutboxWorker?.wake();
      },
    },
  );

  registerPostRoute(
    ROUTES.resendInvitation,
    async ({ request, who, tx, now }) => {
      const params = parseInput(InvitationIdParams, request.params);
      const snapshot = await loadPermissionSnapshot(tx, who);
      assertCorePermission(snapshot, CORE_PERMISSIONS.keys["employees.manage"], {});
      const result = await resendInvitation(tx, {
        organizationId: who.organizationId,
        invitationId: params.invitationId,
        actor: invitationActorFromRequest(request, who),
        now: customNow ? now : undefined,
      });
      return result.invitation;
    },
    {
      onCommit: () => {
        mailOutboxWorker?.wake();
      },
    },
  );

  app.route({
    method: ROUTES.revokeInvitation.method,
    url: toFastifyPath(ROUTES.revokeInvitation.path),
    handler: async (request, reply) => {
      const who = await caller(request);
      const params = parseInput(InvitationIdParams, request.params);
      const explicitNow = customNow?.();

      await withOrganization(db, who.organizationId, async (tx) => {
        const snapshot = await loadPermissionSnapshot(tx, who);
        assertCorePermission(snapshot, CORE_PERMISSIONS.keys["employees.manage"], {});
        await revokeInvitation(tx, {
          organizationId: who.organizationId,
          invitationId: params.invitationId,
          actor: invitationActorFromRequest(request, who),
          now: explicitNow,
        });
      });

      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.listUnits.method,
    url: toFastifyPath(ROUTES.listUnits.path),
    handler: async (request) => {
      const who = await caller(request);
      const page = parsePageQuery(request.query, ListUnitsFilter);
      const where = {
        ...(page.status ? { status: page.status } : {}),
        ...(page.afterId ? { id: { gt: page.afterId } } : {}),
      };
      const rows = await withOrganization(db, who.organizationId, (tx) =>
        tx.organizationUnit.findMany({
          ...(Object.keys(where).length > 0 ? { where } : {}),
          orderBy: { id: "asc" },
          take: page.limit + 1,
        }),
      );
      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(request, items.map(serializeUnit), nextCursor);
    },
  });

  registerPostRoute(ROUTES.createUnit, async ({ request, who, tx }) => {
    const body = parseInput(CreateUnit, request.body);
    await lockOrganizationUnits(tx, who.organizationId);
    if (body.parentId) await assertUnitExists(tx, body.parentId, "Nie znaleziono jednostki nadrzędnej");
    const snapshot = await loadPermissionSnapshot(tx, who);
    assertCorePermission(
      snapshot,
      CORE_PERMISSIONS.keys["structure.manage"],
      body.parentId ? { unitIds: [body.parentId] } : {},
    );
    if (body.parentId) {
      const parent = await tx.organizationUnit.findUnique({
        where: { id: body.parentId },
        select: { id: true, status: true },
      });
      if (!parent) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono jednostki nadrzędnej");
      if (parent.status === "ARCHIVED") {
        throw new ApiFailure(409, "CONFLICT", "Nie można dodać jednostki pod zarchiwizowaną jednostką");
      }
    }
    const created = await tx.organizationUnit.create({
      data: {
        id: uuidv7(),
        organizationId: who.organizationId,
        parentId: body.parentId ?? null,
        name: body.name,
        type: body.type,
      },
    });
    await emitCoreEvent(
      tx,
      organizationUnitCreated,
      {
        organizationId: who.organizationId,
        resourceType: "unit",
        resourceId: created.id,
        resourceVersion: created.version,
      },
      { name: created.name, type: created.type, parentId: created.parentId, status: created.status },
    );
    await writeAudit(tx, request, who, {
      action: "unit.created",
      resourceType: "unit",
      resourceId: created.id,
      metadata: {
        type: created.type,
        parentId: created.parentId,
      },
    });
    return serializeUnit(created);
  });

  app.route({
    method: ROUTES.updateUnit.method,
    url: toFastifyPath(ROUTES.updateUnit.path),
    handler: async (request) => {
      const who = await caller(request);
      const params = parseInput(UnitIdParams, request.params);
      const body = parseInput(UpdateUnit, request.body);

      try {
        const updated = await withOrganization(db, who.organizationId, async (tx) => {
          await lockOrganizationUnits(tx, who.organizationId);
          const unit = await tx.organizationUnit.findUnique({ where: { id: params.unitId } });
          if (!unit) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono jednostki organizacyjnej");
          const snapshot = await loadPermissionSnapshot(tx, who);
          assertCorePermission(snapshot, CORE_PERMISSIONS.keys["structure.manage"], { unitIds: [params.unitId] });

          if (body.parentId !== undefined && body.parentId !== unit.parentId) {
            if (body.parentId) await assertUnitExists(tx, body.parentId, "Nie znaleziono jednostki nadrzędnej");
            assertCorePermission(
              snapshot,
              CORE_PERMISSIONS.keys["structure.manage"],
              body.parentId ? { unitIds: [body.parentId] } : {},
            );
          }

          const nextStatus = body.status ?? unit.status;
          const nextParentId = body.parentId !== undefined ? body.parentId : unit.parentId;

          if (body.parentId !== undefined && body.parentId !== null) {
            if (body.parentId === unit.id) {
              throw new ApiFailure(409, "CONFLICT", "Jednostka nie może być własnym rodzicem");
            }
            const parent = await tx.organizationUnit.findUnique({
              where: { id: body.parentId },
              select: { id: true, status: true },
            });
            if (!parent) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono jednostki nadrzędnej");
            if (nextStatus === "ACTIVE" && parent.status === "ARCHIVED") {
              throw new ApiFailure(409, "CONFLICT", "Nie można przenieść aktywnej jednostki pod zarchiwizowaną");
            }
            if (await createsUnitCycle(tx, unit.id, body.parentId)) {
              throw new ApiFailure(409, "CONFLICT", "Przeniesienie utworzyłoby cykl w strukturze jednostek");
            }
          } else if (body.status === "ACTIVE" && unit.status !== "ACTIVE" && nextParentId) {
            const parent = await tx.organizationUnit.findUnique({
              where: { id: nextParentId },
              select: { status: true },
            });
            if (parent?.status === "ARCHIVED") {
              throw new ApiFailure(409, "CONFLICT", "Nie można przywrócić jednostki pod zarchiwizowaną jednostką");
            }
          }

          if (body.status === "ARCHIVED" && unit.status !== "ARCHIVED") {
            const activeChild = await tx.organizationUnit.findFirst({
              where: { parentId: unit.id, status: "ACTIVE" },
              select: { id: true },
            });
            if (activeChild) {
              throw new ApiFailure(
                409,
                "CONFLICT",
                "Nie można zarchiwizować jednostki, która ma aktywne jednostki podrzędne",
              );
            }
          }

          const changes: Record<string, { old: string | null; new: string | null }> = {};
          if (body.name !== undefined && body.name !== unit.name) {
            changes.name = { old: unit.name, new: body.name };
          }
          if (body.parentId !== undefined && body.parentId !== unit.parentId) {
            changes.parentId = { old: unit.parentId, new: body.parentId };
          }
          if (body.status !== undefined && body.status !== unit.status) {
            changes.status = { old: unit.status, new: body.status };
          }

          const changed = Object.keys(changes).length > 0;
          const next = await tx.organizationUnit.update({
            where: { id: unit.id },
            data: {
              ...(body.name !== undefined ? { name: body.name } : {}),
              ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
              ...(body.status !== undefined ? { status: body.status } : {}),
              ...(changed ? { version: { increment: 1 } } : {}),
            },
          });

          if (changed) {
            // Archiwizacja to osobne zdarzenie; przywrócenie i inne zmiany to `organization.unit.updated`
            const archived = changes.status !== undefined && next.status === "ARCHIVED";
            await emitCoreEvent(
              tx,
              archived ? organizationUnitArchived : organizationUnitUpdated,
              {
                organizationId: who.organizationId,
                resourceType: "unit",
                resourceId: next.id,
                resourceVersion: next.version,
              },
              { name: next.name, type: next.type, parentId: next.parentId, status: next.status },
            );
          }

          if (changed) {
            await writeAudit(tx, request, who, {
              action: "unit.updated",
              resourceType: "unit",
              resourceId: next.id,
              metadata: { changes },
            });
          }

          return next;
        });
        return send(request, serializeUnit(updated));
      } catch (error) {
        if (isCycleError(error)) {
          throw new ApiFailure(409, "CONFLICT", "Przeniesienie utworzyłoby cykl w strukturze jednostek");
        }
        throw error;
      }
    },
  });

  app.route({
    method: ROUTES.listUnitMembers.method,
    url: toFastifyPath(ROUTES.listUnitMembers.path),
    handler: async (request) => {
      const who = await caller(request);
      const params = parseInput(UnitIdParams, request.params);
      const page = parsePageQuery(request.query);
      const rows = await withOrganization(db, who.organizationId, async (tx) => {
        const unit = await tx.organizationUnit.findUnique({
          where: { id: params.unitId },
          select: { id: true },
        });
        if (!unit) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono jednostki organizacyjnej");
        return tx.unitMembership.findMany({
          where: {
            unitId: params.unitId,
            ...(page.afterId ? { id: { gt: page.afterId } } : {}),
          },
          include: { employee: { include: { account: { select: { id: true, status: true } } } } },
          orderBy: { id: "asc" },
          take: page.limit + 1,
        });
      });
      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(request, items.map(serializeUnitMember), nextCursor);
    },
  });

  app.route({
    method: ROUTES.putUnitMember.method,
    url: toFastifyPath(ROUTES.putUnitMember.path),
    handler: async (request) => {
      const who = await caller(request);
      const params = parseInput(UnitMemberParams, request.params);
      const body = parseInput(PutUnitMember, request.body);
      const membership = await withOrganization(db, who.organizationId, async (tx) => {
        await lockOrganizationUnits(tx, who.organizationId);
        await assertUnitExists(tx, params.unitId, "Nie znaleziono jednostki organizacyjnej");
        const snapshot = await loadPermissionSnapshot(tx, who);
        assertCorePermission(snapshot, CORE_PERMISSIONS.keys["structure.manage"], { unitIds: [params.unitId] });
        return upsertUnitMembership(tx, request, who, {
          unitId: params.unitId,
          employeeId: params.employeeId,
          role: body.role,
        });
      });
      return send(request, serializeUnitMember(membership));
    },
  });

  app.route({
    method: ROUTES.deleteUnitMember.method,
    url: toFastifyPath(ROUTES.deleteUnitMember.path),
    handler: async (request, reply) => {
      const who = await caller(request);
      const params = parseInput(UnitMemberParams, request.params);
      await withOrganization(db, who.organizationId, async (tx) => {
        await assertUnitExists(tx, params.unitId, "Nie znaleziono jednostki organizacyjnej");
        const snapshot = await loadPermissionSnapshot(tx, who);
        assertCorePermission(snapshot, CORE_PERMISSIONS.keys["structure.manage"], { unitIds: [params.unitId] });
        const unit = await tx.organizationUnit.findUnique({
          where: { id: params.unitId },
          select: { id: true },
        });
        if (!unit) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono jednostki organizacyjnej");
        const existing = await tx.unitMembership.findUnique({
          where: { unitId_employeeId: { unitId: params.unitId, employeeId: params.employeeId } },
          select: { id: true, role: true },
        });
        if (!existing) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przypisania pracownika do jednostki");
        }
        await tx.unitMembership.delete({ where: { id: existing.id } });
        const bumped = await tx.organizationUnit.update({
          where: { id: params.unitId },
          data: { version: { increment: 1 } },
          select: { version: true },
        });
        await emitCoreEvent(
          tx,
          organizationUnitMemberRemoved,
          {
            organizationId: who.organizationId,
            resourceType: "unit",
            resourceId: params.unitId,
            resourceVersion: bumped.version,
          },
          { employeeId: params.employeeId, role: existing.role },
        );
        await writeAudit(tx, request, who, {
          action: "unit.member.removed",
          resourceType: "unit_member",
          resourceId: existing.id,
          metadata: {
            unitId: params.unitId,
            employeeId: params.employeeId,
            role: existing.role,
          },
        });
      });
      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.listPermissions.method,
    url: toFastifyPath(ROUTES.listPermissions.path),
    handler: async (request) => {
      await caller(request);
      const page = parsePageQuery(request.query, ListPermissionsFilter);
      const where = {
        ...(page.product === "core"
          ? { productId: null }
          : page.product !== undefined
            ? { product: { is: { key: page.product } } }
            : {}),
        ...(page.includeDeprecated ? {} : { deprecatedAt: null }),
        ...(page.afterId ? { id: { gt: page.afterId } } : {}),
      };
      const rows = await db.permission.findMany({
        ...(Object.keys(where).length > 0 ? { where } : {}),
        include: { product: { select: { key: true } } },
        orderBy: { id: "asc" },
        take: page.limit + 1,
      });
      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(request, items.map(serializePermission), nextCursor);
    },
  });

  app.route({
    method: ROUTES.registerProductPermissions.method,
    url: toFastifyPath(ROUTES.registerProductPermissions.path),
    handler: async (request) => {
      const machine = await machineCaller(request, PERMISSIONS_REGISTER_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const product = await db.product.findUnique({
        where: { key: params.productKey },
        select: { id: true, key: true, registrationClientId: true },
      });
      if (!product) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono produktu");
      }
      if (!product.registrationClientId || product.registrationClientId !== machine.clientId) {
        throw new ApiFailure(403, "PERMISSION_DENIED", "Ten klient nie może rejestrować uprawnień wskazanego produktu");
      }
      const userAgent = request.headers["user-agent"];
      try {
        const summary = await registerPermissions({
          db,
          product: { id: product.id, key: product.key },
          manifest: request.body,
          actor: {
            type: "PRODUCT",
            requestId: request.id,
            ipAddress: request.ip || null,
            userAgent: typeof userAgent === "string" && userAgent.length > 0 ? userAgent : null,
          },
        });
        return send(request, summary);
      } catch (error) {
        if (error instanceof ManifestValidationError) {
          throw new ApiFailure(422, "VALIDATION_FAILED", error.message, error.details);
        }
        throw error;
      }
    },
  });

  app.route({
    method: ROUTES.registerProductRoleTemplates.method,
    url: toFastifyPath(ROUTES.registerProductRoleTemplates.path),
    handler: async (request) => {
      const machine = await machineCaller(request, PERMISSIONS_REGISTER_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const product = await db.product.findUnique({
        where: { key: params.productKey },
        select: { id: true, key: true, registrationClientId: true },
      });
      if (!product) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono produktu");
      }
      if (!product.registrationClientId || product.registrationClientId !== machine.clientId) {
        throw new ApiFailure(
          403,
          "PERMISSION_DENIED",
          "Ten klient nie może rejestrować szablonów ról wskazanego produktu",
        );
      }
      const userAgent = request.headers["user-agent"];
      try {
        const summary = await registerRoleTemplates({
          db,
          product: { id: product.id, key: product.key },
          manifest: request.body,
          actor: {
            type: "PRODUCT",
            requestId: request.id,
            ipAddress: request.ip || null,
            userAgent: typeof userAgent === "string" && userAgent.length > 0 ? userAgent : null,
          },
        });
        return send(request, summary);
      } catch (error) {
        if (error instanceof ManifestValidationError) {
          throw new ApiFailure(422, "VALIDATION_FAILED", error.message, error.details);
        }
        throw error;
      }
    },
  });

  app.route({
    method: ROUTES.listRoles.method,
    url: toFastifyPath(ROUTES.listRoles.path),
    handler: async (request) => {
      const who = await caller(request);
      const page = parsePageQuery(request.query, ListRolesFilter);
      const where = {
        ...(page.product === "core"
          ? { productId: null }
          : page.product !== undefined
            ? { product: { is: { key: page.product } } }
            : {}),
        ...(page.includeTemplates ? {} : { organizationId: who.organizationId }),
        ...(page.includeArchived ? {} : { archivedAt: null }),
        ...(page.afterId ? { id: { gt: page.afterId } } : {}),
      };
      const rows = await withOrganization(db, who.organizationId, (tx) =>
        tx.role.findMany({
          ...(Object.keys(where).length > 0 ? { where } : {}),
          include: {
            product: { select: { key: true } },
            permissions: { select: { permission: { select: { key: true } } } },
          },
          orderBy: { id: "asc" },
          take: page.limit + 1,
        }),
      );
      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(request, items.map(serializeRole), nextCursor);
    },
  });

  app.route({
    method: ROUTES.getRole.method,
    url: toFastifyPath(ROUTES.getRole.path),
    handler: async (request) => {
      const who = await caller(request);
      const params = parseInput(RoleIdParams, request.params);
      const role = await withOrganization(db, who.organizationId, (tx) =>
        tx.role.findUnique({
          where: { id: params.roleId },
          include: {
            product: { select: { key: true } },
            permissions: { select: { permission: { select: { key: true } } } },
          },
        }),
      );
      if (!role) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono roli");
      }
      return send(request, serializeRole(role));
    },
  });

  registerPostRoute(ROUTES.createRole, async ({ request, who, tx }) => {
    const body = parseInput(CreateRole, request.body);

    try {
      const snapshot = await loadPermissionSnapshot(tx, who);
      assertCorePermission(snapshot, CORE_PERMISSIONS.keys["roles.manage"], {});

      if ("copyFromRoleId" in body) {
        const source = await tx.role.findUnique({
          where: { id: body.copyFromRoleId },
          include: {
            product: { select: { key: true } },
            permissions: {
              select: { permission: { select: { id: true, key: true, deprecatedAt: true } } },
            },
          },
        });
        if (!source) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono kopiowanej roli");
        }
        if (source.archivedAt !== null) {
          throw new ApiFailure(409, "CONFLICT", "Nie można skopiować zarchiwizowanej roli");
        }
        const activePermissions = source.permissions
          .filter((rp) => rp.permission.deprecatedAt === null)
          .map((rp) => ({ id: rp.permission.id, key: rp.permission.key }));

        const roleId = uuidv7();
        const role = await tx.role.create({
          data: {
            id: roleId,
            organizationId: who.organizationId,
            productId: source.productId,
            key: null,
            name: body.name ?? source.name,
            description: body.description !== undefined ? body.description : source.description,
            copiedFromRoleId: source.id,
          },
        });
        if (activePermissions.length > 0) {
          await tx.rolePermission.createMany({
            data: activePermissions.map((perm) => ({ roleId, permissionId: perm.id })),
          });
        }
        await writeAudit(tx, request, who, {
          action: "role.created",
          resourceType: "role",
          resourceId: role.id,
          metadata: {
            copiedFromRoleId: source.id,
            product: source.product?.key ?? null,
            permissions: activePermissions.map((perm) => perm.key).sort(),
          },
        });
        return serializeRole({
          ...role,
          product: source.product,
          permissions: activePermissions.map((perm) => ({ permission: { key: perm.key } })),
        });
      }

      if (body.product === "core") {
        throw new ApiFailure(422, "VALIDATION_FAILED", "Błędne dane wejściowe", [
          { field: "product", message: 'Dla roli platformowej podaj wartość null zamiast "core"' },
        ]);
      }

      let product: { id: string; key: string } | null = null;
      if (body.product !== null) {
        product = await tx.product.findUnique({
          where: { key: body.product },
          select: { id: true, key: true },
        });
        if (!product) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono produktu");
        }
      }

      const resolvedPermissions = await resolveActiveRolePermissions(
        tx,
        product?.id ?? null,
        product?.key ?? "core",
        body.permissions,
      );

      const roleId = uuidv7();
      const role = await tx.role.create({
        data: {
          id: roleId,
          organizationId: who.organizationId,
          productId: product?.id ?? null,
          key: null,
          name: body.name,
          description: body.description ?? null,
          copiedFromRoleId: null,
        },
      });
      await tx.rolePermission.createMany({
        data: resolvedPermissions.map((perm) => ({ roleId, permissionId: perm.id })),
      });
      await writeAudit(tx, request, who, {
        action: "role.created",
        resourceType: "role",
        resourceId: role.id,
        metadata: {
          product: product?.key ?? null,
          permissions: resolvedPermissions.map((perm) => perm.key).sort(),
        },
      });
      return serializeRole({
        ...role,
        product: product ? { key: product.key } : null,
        permissions: resolvedPermissions.map((perm) => ({ permission: { key: perm.key } })),
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiFailure(409, "CONFLICT", "Aktywna rola o takiej nazwie już istnieje w firmie");
      }
      throw error;
    }
  });

  app.route({
    method: ROUTES.updateRole.method,
    url: toFastifyPath(ROUTES.updateRole.path),
    handler: async (request) => {
      const who = await caller(request);
      const params = parseInput(RoleIdParams, request.params);
      const body = parseInput(UpdateRole, request.body);

      try {
        const updated = await withOrganization(db, who.organizationId, async (tx) => {
          await lockRole(tx, params.roleId);
          const snapshot = await loadPermissionSnapshot(tx, who);
          assertCorePermission(snapshot, CORE_PERMISSIONS.keys["roles.manage"], {});

          const role = await tx.role.findUnique({
            where: { id: params.roleId },
            include: {
              product: { select: { key: true } },
              permissions: { select: { permissionId: true, permission: { select: { key: true } } } },
            },
          });
          if (!role) {
            throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono roli");
          }
          if (role.organizationId === null) {
            throw new ApiFailure(403, "PERMISSION_DENIED", "Nie można modyfikować gotowej roli (szablonu)");
          }
          if (role.archivedAt !== null) {
            throw new ApiFailure(409, "CONFLICT", "Nie można modyfikować zarchiwizowanej roli");
          }

          let resolvedPermissions: { id: string; key: string }[] | null = null;
          if (body.permissions !== undefined) {
            resolvedPermissions = await resolveActiveRolePermissions(
              tx,
              role.productId,
              role.product?.key ?? "core",
              body.permissions,
            );
          }

          const changes: Record<string, { old: string | string[] | null; new: string | string[] | null }> = {};
          if (body.name !== undefined && body.name !== role.name) {
            changes.name = { old: role.name, new: body.name };
          }
          if (body.description !== undefined && body.description !== role.description) {
            changes.description = { old: role.description, new: body.description };
          }

          let nextPermissions = role.permissions.map((rp) => ({ permission: { key: rp.permission.key } }));
          if (resolvedPermissions !== null) {
            const currentIds = new Set(role.permissions.map((rp) => rp.permissionId));
            const desiredIds = new Set(resolvedPermissions.map((perm) => perm.id));
            const toDelete = [...currentIds].filter((id) => !desiredIds.has(id));
            const toAdd = [...desiredIds].filter((id) => !currentIds.has(id));

            if (toDelete.length > 0 || toAdd.length > 0) {
              if (toDelete.length > 0) {
                await tx.rolePermission.deleteMany({
                  where: { roleId: role.id, permissionId: { in: toDelete } },
                });
              }
              if (toAdd.length > 0) {
                await tx.rolePermission.createMany({
                  data: toAdd.map((permissionId) => ({ roleId: role.id, permissionId })),
                });
              }
              await bumpAuthzRevisions(tx, who.organizationId, { roleAssignments: { some: { roleId: role.id } } });
              changes.permissions = {
                old: role.permissions.map((rp) => rp.permission.key).sort(),
                new: resolvedPermissions.map((perm) => perm.key).sort(),
              };
            }
            nextPermissions = resolvedPermissions.map((perm) => ({ permission: { key: perm.key } }));
          }

          const nextRole =
            body.name !== undefined || body.description !== undefined || Object.keys(changes).length > 0
              ? await tx.role.update({
                  where: { id: role.id },
                  data: {
                    ...(body.name !== undefined ? { name: body.name } : {}),
                    ...(body.description !== undefined ? { description: body.description } : {}),
                    ...(body.name === undefined && body.description === undefined ? { updatedAt: new Date() } : {}),
                  },
                })
              : role;

          if (Object.keys(changes).length > 0) {
            await writeAudit(tx, request, who, {
              action: "role.updated",
              resourceType: "role",
              resourceId: role.id,
              metadata: { changes },
            });
          }

          return {
            ...nextRole,
            product: role.product,
            permissions: nextPermissions,
          };
        });
        return send(request, serializeRole(updated));
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ApiFailure(409, "CONFLICT", "Aktywna rola o takiej nazwie już istnieje w firmie");
        }
        throw error;
      }
    },
  });

  app.route({
    method: ROUTES.archiveRole.method,
    url: toFastifyPath(ROUTES.archiveRole.path),
    handler: async (request, reply) => {
      const who = await caller(request);
      const params = parseInput(RoleIdParams, request.params);

      await withOrganization(db, who.organizationId, async (tx) => {
        await lockRole(tx, params.roleId);
        const snapshot = await loadPermissionSnapshot(tx, who);
        assertCorePermission(snapshot, CORE_PERMISSIONS.keys["roles.manage"], {});

        const role = await tx.role.findUnique({
          where: { id: params.roleId },
          select: { id: true, organizationId: true, archivedAt: true },
        });
        if (!role) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono roli");
        }
        if (role.organizationId === null) {
          throw new ApiFailure(403, "PERMISSION_DENIED", "Nie można archiwizować gotowej roli (szablonu)");
        }
        if (role.archivedAt !== null) {
          throw new ApiFailure(409, "CONFLICT", "Rola jest już zarchiwizowana");
        }

        const assignmentCount = await tx.roleAssignment.count({ where: { roleId: role.id } });
        if (assignmentCount > 0) {
          throw new ApiFailure(409, "CONFLICT", "Nie można zarchiwizować roli, która ma aktywne przypisania");
        }

        await tx.role.update({
          where: { id: role.id },
          data: { archivedAt: new Date() },
        });
        await bumpAuthzRevisions(tx, who.organizationId, { roleAssignments: { some: { roleId: role.id } } });
        await writeAudit(tx, request, who, {
          action: "role.archived",
          resourceType: "role",
          resourceId: role.id,
          metadata: {},
        });
      });

      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.listRoleAssignments.method,
    url: toFastifyPath(ROUTES.listRoleAssignments.path),
    handler: async (request) => {
      const who = await caller(request);
      const page = parsePageQuery(request.query, ListRoleAssignmentsFilter);
      const rows = await withOrganization(db, who.organizationId, async (tx) => {
        const snapshot = await loadPermissionSnapshot(tx, who);
        const canViewAll = canViewAllRoleAssignments(snapshot);
        if (!canViewAll && page.accountId && page.accountId !== who.accountId) {
          return [];
        }
        const effectiveAccountId = canViewAll ? page.accountId : who.accountId;
        const where = {
          ...(effectiveAccountId ? { accountId: effectiveAccountId } : {}),
          ...(page.roleId ? { roleId: page.roleId } : {}),
          ...(page.afterId ? { id: { gt: page.afterId } } : {}),
        };
        return tx.roleAssignment.findMany({
          ...(Object.keys(where).length > 0 ? { where } : {}),
          orderBy: { id: "asc" },
          take: page.limit + 1,
        });
      });
      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(request, items.map(serializeRoleAssignment), nextCursor);
    },
  });

  registerPostRoute(ROUTES.createRoleAssignment, async ({ request, who, tx }) => {
    const body = parseInput(CreateRoleAssignment, request.body);

    try {
      await lockRole(tx, body.roleId);
      const snapshot = await loadPermissionSnapshot(tx, who);
      return serializeRoleAssignment(await createRoleAssignmentFor(tx, request, who, snapshot, body));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiFailure(409, "CONFLICT", "To konto ma już przypisaną tę rolę w tym zakresie");
      }
      throw error;
    }
  });

  app.route({
    method: ROUTES.deleteRoleAssignment.method,
    url: toFastifyPath(ROUTES.deleteRoleAssignment.path),
    handler: async (request, reply) => {
      const who = await caller(request);
      const params = parseInput(AssignmentIdParams, request.params);

      await withOrganization(db, who.organizationId, async (tx) => {
        const snapshot = await loadPermissionSnapshot(tx, who);
        if (!hasAnyRoleAssignPermission(snapshot)) {
          throw new PermissionError(CORE_PERMISSIONS.keys["roles.assign"]);
        }

        const assignment = await tx.roleAssignment.findUnique({
          where: { id: params.assignmentId },
          include: {
            role: {
              select: {
                permissions: { select: { permission: { select: { key: true, deprecatedAt: true } } } },
              },
            },
          },
        });
        if (!assignment) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przypisania roli");
        }

        const grantScope = toGrantScope(assignment.scopeType, assignment.scopeId);
        // Dla RESOURCE oznacza to `core.roles.assign` w całej firmie
        assertCanAssignInScope(snapshot, grantScope);
        // Przypisanie RESOURCE (np. gość projektu nadany przez produkt) odbiera każdy z `core.roles.assign`
        // w całej firmie, także bez uprawnień tej roli: odebranie tylko zmniejsza dostęp (ADR-0109 pkt 8).
        // W zakresie firmy i jednostek zostaje reguła delegowania (ADR-0035).
        if (grantScope.type !== "RESOURCE") {
          const activePermissionKeys = assignment.role.permissions
            .filter((rp) => rp.permission.deprecatedAt === null)
            .map((rp) => rp.permission.key);
          assertCanDelegateRole(snapshot, activePermissionKeys, grantScope);
        }

        await tx.roleAssignment.delete({ where: { id: assignment.id } });
        await bumpAuthzRevisions(tx, who.organizationId, { id: assignment.accountId });
        await writeAudit(tx, request, who, {
          action: "role.revoked",
          resourceType: "role_assignment",
          resourceId: assignment.id,
          metadata: {
            accountId: assignment.accountId,
            roleId: assignment.roleId,
            scopeType: assignment.scopeType,
            scopeId: assignment.scopeId,
          },
        });
      });

      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.getProductPermissionSnapshot.method,
    url: toFastifyPath(ROUTES.getProductPermissionSnapshot.path),
    handler: async (request) => {
      const machine = await machineCaller(request, PERMISSIONS_READ_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const query = parseInput(PermissionSnapshotQuery, request.query);

      const product = await db.product.findUnique({
        where: { key: params.productKey },
        select: { id: true, key: true, registrationClientId: true },
      });
      if (!product) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono produktu");
      }
      if (!product.registrationClientId || product.registrationClientId !== machine.clientId) {
        throw new ApiFailure(
          403,
          "PERMISSION_DENIED",
          "Ten klient nie może odczytywać migawki uprawnień wskazanego produktu",
        );
      }

      const snapshot = await withOrganization(db, query.organizationId, async (tx) => {
        const account = await tx.account.findUnique({
          where: { id: query.accountId },
          select: {
            id: true,
            organizationId: true,
            status: true,
            authzRevision: true,
            organization: { select: { ownerAccountId: true } },
          },
        });
        if (!account) {
          // Osoba wsparcia nie ma konta w firmie: `sub` jej tokenu to identyfikator wejścia operatora (ADR-0119)
          const support = await loadSupportSnapshot(tx, { entryId: query.accountId, product });
          if (support) return support;
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono konta w firmie");
        }
        return loadPermissionSnapshot(tx, {
          accountId: account.id,
          organizationId: account.organizationId,
          authzRevision: account.authzRevision,
          isOwner: account.organization.ownerAccountId === account.id,
          accountStatus: account.status,
          product: { id: product.id, key: product.key },
        });
      });

      return send(request, snapshot);
    },
  });

  async function requireProductForMachine(productKey: string, clientId: string, deniedMessage: string) {
    const product = await db.product.findUnique({
      where: { key: productKey },
      select: { id: true, key: true, registrationClientId: true },
    });
    if (!product) {
      throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono produktu");
    }
    if (!product.registrationClientId || product.registrationClientId !== clientId) {
      throw new ApiFailure(403, "PERMISSION_DENIED", deniedMessage);
    }
    return product;
  }

  async function assertProductReadsDirectory(tx: Tx, organizationId: string, productId: string) {
    const org = await tx.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, defaultWorkSchedule: true },
    });
    if (!org) {
      throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono firmy");
    }
    const now = new Date();
    const entitlement = await tx.entitlement.findFirst({
      where: {
        productId,
        status: "ACTIVE",
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      select: { id: true },
    });
    // Po końcu dostępu produkt czyta katalog tylko wtedy, gdy właśnie przygotowuje swoją część eksportu firmy.
    // Inaczej archiwa z ostatnich 30 dni umowy miałyby identyfikatory zamiast nazwisk (ADR-0120).
    const allowed =
      entitlement ??
      (await tx.dataExportPart.findFirst({
        where: { productId, completedAt: null, leaseUntil: { gt: now } },
        select: { id: true },
      }));
    if (!allowed) {
      throw new ApiFailure(403, "PERMISSION_DENIED", "Firma nie ma aktywnego dostępu do tego produktu");
    }
    return org;
  }

  app.route({
    method: ROUTES.listProductDirectoryUnits.method,
    url: toFastifyPath(ROUTES.listProductDirectoryUnits.path),
    handler: async (request) => {
      const machine = await machineCaller(request, DIRECTORY_READ_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const page = parsePageQuery(request.query, DirectoryUnitsFilter);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może odczytywać katalogu wskazanego produktu",
      );

      const rows = await withOrganization(db, page.organizationId, async (tx) => {
        await assertProductReadsDirectory(tx, page.organizationId, product.id);
        return tx.organizationUnit.findMany({
          where: {
            ...(page.status ? { status: page.status } : {}),
            ...(page.afterId ? { id: { gt: page.afterId } } : {}),
          },
          select: { id: true, parentId: true, name: true, type: true, status: true },
          orderBy: { id: "asc" },
          take: page.limit + 1,
        });
      });

      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(request, items satisfies DirectoryUnit[], nextCursor);
    },
  });

  app.route({
    method: ROUTES.listProductDirectoryUnitMembers.method,
    url: toFastifyPath(ROUTES.listProductDirectoryUnitMembers.path),
    handler: async (request) => {
      const machine = await machineCaller(request, DIRECTORY_READ_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const page = parsePageQuery(request.query, DirectoryUnitMembersFilter);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może odczytywać katalogu wskazanego produktu",
      );

      const unitIds = page.unitId ? [...new Set(page.unitId)] : undefined;
      const { rows, orgDefaultSchedule } = await withOrganization(db, page.organizationId, async (tx) => {
        const org = await assertProductReadsDirectory(tx, page.organizationId, product.id);
        const rows = await tx.unitMembership.findMany({
          where: {
            ...(unitIds ? { unitId: { in: unitIds } } : {}),
            ...(page.afterId ? { id: { gt: page.afterId } } : {}),
          },
          select: {
            id: true,
            unitId: true,
            employeeId: true,
            role: true,
            employee: { select: { workSchedule: true, account: { select: { id: true } } } },
          },
          orderBy: { id: "asc" },
          take: page.limit + 1,
        });
        return { rows, orgDefaultSchedule: serializeWorkSchedule(org.defaultWorkSchedule) };
      });

      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(
        request,
        items.map((row): DirectoryUnitMember => {
          const schedule = serializeWorkSchedule(row.employee.workSchedule);
          return {
            unitId: row.unitId,
            employeeId: row.employeeId,
            accountId: row.employee.account?.id ?? null,
            role: row.role,
            workSchedule: schedule,
            effectiveWorkSchedule: effectiveWorkSchedule(schedule, orgDefaultSchedule),
          };
        }),
        nextCursor,
      );
    },
  });

  app.route({
    method: ROUTES.listProductEvents.method,
    url: toFastifyPath(ROUTES.listProductEvents.path),
    handler: async (request) => {
      const machine = await machineCaller(request, EVENTS_READ_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const query = parseInput(ProductEventsQuery, request.query ?? {});
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może odczytywać zdarzeń wskazanego produktu",
      );
      // Funkcja bazy (SECURITY DEFINER) zwraca tylko zdarzenia firm z aktywnym dostępem do tego produktu
      const items = await readProductEventFeed(db, product.id, BigInt(query.cursor ?? "0"), query.limit);
      const last = items.at(-1);
      return sendList(request, items, items.length === query.limit && last ? last.sequence : null);
    },
  });

  app.route({
    method: ROUTES.publishProductEvents.method,
    url: toFastifyPath(ROUTES.publishProductEvents.path),
    handler: async (request, reply) => {
      const machine = await machineCaller(request, EVENTS_PUBLISH_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może publikować zdarzeń wskazanego produktu",
      );
      const body = parseInput(PublishProductEventsRequest, request.body);
      try {
        const result = await publishProductEvents(db, {
          productId: product.id,
          productKey: product.key,
          events: body.events,
          now: getNow(),
        });
        return reply.status(ROUTES.publishProductEvents.successStatus).send(send(request, result));
      } catch (error) {
        if (error instanceof ProductEventsError) {
          throw new ApiFailure(error.status, error.code, error.message, error.details);
        }
        throw error;
      }
    },
  });

  app.route({
    method: ROUTES.reportProductUsage.method,
    url: toFastifyPath(ROUTES.reportProductUsage.path),
    handler: async (request) => {
      const machine = await machineCaller(request, USAGE_REPORT_SCOPE);
      const params = parseInput(OrganizationProductParams, request.params);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może zgłaszać zużycia wskazanego produktu",
      );
      const body = parseInput(ReportUsage, request.body);
      const { status, mailQueued } = await withOrganization(db, params.organizationId, (tx) =>
        reportProductUsage(tx, {
          organizationId: params.organizationId,
          productId: product.id,
          limitKey: body.limitKey,
          used: body.used,
          defaults: usageLimits,
          now: getNow(),
        }),
      );
      if (mailQueued) mailOutboxWorker?.wake();
      return send(request, status);
    },
  });

  app.route({
    method: ROUTES.getProductInvoice.method,
    url: toFastifyPath(ROUTES.getProductInvoice.path),
    handler: async (request) => {
      const machine = await machineCaller(request, INVOICES_READ_SCOPE);
      const { productKey, organizationId, invoiceId } = parseInput(OrganizationProductInvoiceParams, request.params);
      const product = await requireProductForMachine(
        productKey,
        machine.clientId,
        "Ten klient nie może czytać faktur wskazanego produktu",
      );
      const invoice = await withOrganization(db, organizationId, async (tx) => {
        await assertProductReadsDirectory(tx, organizationId, product.id);
        return getInvoice(tx, organizationId, invoiceId, getNow());
      });
      const pdf = await createInvoiceDownload(db, requireExportStorage(), { organizationId, invoiceId, file: "pdf" });
      return send(request, { ...invoice, pdf } satisfies ProductInvoice);
    },
  });

  app.route({
    method: ROUTES.createProductAuditEntry.method,
    url: toFastifyPath(ROUTES.createProductAuditEntry.path),
    config: { idempotent: true },
    handler: async (request, reply) => {
      const machine = await machineCaller(request, AUDIT_WRITE_SCOPE);
      const idempotencyKey = parseIdempotencyKeyHeader(extractIdempotencyKeyHeader(request));
      const params = parseInput(OrganizationIdParams, request.params);
      const product = await db.product.findUnique({
        where: { registrationClientId: machine.clientId },
        select: { id: true, key: true },
      });
      if (!product) {
        throw new ApiFailure(403, "PERMISSION_DENIED", "Ten klient nie jest przypisany do żadnego produktu");
      }

      const runWrite = async (tx: Tx, now: Date) => {
        const body = parseInput(CreateProductAuditEntry, request.body);
        if (!body.action.startsWith(`${product.key}.`)) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
            { field: "action", message: `Akcja musi zaczynać się od „${product.key}.”` },
          ]);
        }
        if (!(await hasActiveEntitlementForWrite(tx, params.organizationId, product.id, now))) {
          throw new ApiFailure(403, "PERMISSION_DENIED", "Firma nie ma aktywnego dostępu do tego produktu");
        }
        let support: ProductAuditSupportActor | null = null;
        if (body.actorAccountId) {
          // RLS widzi tylko konta tej firmy, więc konto innej firmy wygląda jak nieistniejące
          const actor = await tx.account.findUnique({ where: { id: body.actorAccountId }, select: { id: true } });
          support = actor ? null : await findSupportActor(tx, { entryId: body.actorAccountId, productId: product.id });
          if (!actor && !support) {
            throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
              { field: "actorAccountId", message: "Konto nie należy do tej firmy" },
            ]);
          }
        }
        const entry = await writeProductAudit(tx, {
          organizationId: params.organizationId,
          productId: product.id,
          actorAccountId: body.actorAccountId ?? null,
          support,
          action: body.action,
          resourceType: body.resourceType,
          resourceId: body.resourceId,
          metadata: body.metadata,
          requestId: request.id,
        });
        return { id: entry.id, createdAt: entry.createdAt.toISOString() };
      };

      if (idempotencyKey === null) {
        const created = await withOrganization(db, params.organizationId, (tx) => runWrite(tx, getNow()));
        return reply.status(ROUTES.createProductAuditEntry.successStatus).send(send(request, created));
      }

      const routeParams =
        request.params && typeof request.params === "object" ? (request.params as Record<string, unknown>) : undefined;
      const outcome = await executeWithIdempotency({
        db,
        organizationId: params.organizationId,
        principal: clientPrincipal(machine.clientId),
        key: idempotencyKey,
        method: ROUTES.createProductAuditEntry.method,
        pathTemplate: ROUTES.createProductAuditEntry.path,
        body: request.body,
        params: routeParams,
        getNow,
        run: async (tx, now) => ({
          status: ROUTES.createProductAuditEntry.successStatus,
          body: send(request, await runWrite(tx, now)),
        }),
      });
      if (outcome.replayed) {
        void reply.header(IDEMPOTENCY_REPLAYED_HEADER, "true");
      }
      return reply.status(outcome.status).send(outcome.body);
    },
  });

  // ── Zmiany kadrowe z produktu kadrowego (core:employees.sync, ADR-0106) ─────────────────────────
  async function productForMachineClient(clientId: string) {
    const product = await db.product.findUnique({
      where: { registrationClientId: clientId },
      select: { id: true, key: true },
    });
    if (!product) {
      throw new ApiFailure(403, "PERMISSION_DENIED", "Ten klient nie jest przypisany do żadnego produktu");
    }
    return product;
  }

  async function assertProductWriteAccess(tx: Tx, organizationId: string, productId: string, now: Date) {
    if (!(await hasActiveEntitlementForWrite(tx, organizationId, productId, now))) {
      throw new ApiFailure(403, "PERMISSION_DENIED", "Firma nie ma aktywnego dostępu do tego produktu");
    }
  }

  app.route({
    method: ROUTES.createHrEmployee.method,
    url: toFastifyPath(ROUTES.createHrEmployee.path),
    config: { idempotent: true },
    handler: async (request, reply) => {
      const machine = await machineCaller(request, EMPLOYEES_SYNC_SCOPE);
      const idempotencyKey = parseIdempotencyKeyHeader(extractIdempotencyKeyHeader(request));
      const params = parseInput(OrganizationIdParams, request.params);
      const product = await productForMachineClient(machine.clientId);

      const runCreate = async (tx: Tx, now: Date) => {
        const body = parseInput(HrCreateEmployee, request.body);
        await assertProductWriteAccess(tx, params.organizationId, product.id, now);
        const workEmail =
          body.workEmail !== undefined
            ? await validateOrganizationWorkEmail(tx, params.organizationId, body.workEmail)
            : null;
        const created = await tx.employee.create({
          data: {
            id: uuidv7(),
            organizationId: params.organizationId,
            firstName: body.firstName,
            lastName: body.lastName,
            workEmail,
            jobTitle: body.jobTitle ?? null,
            ...(body.workSchedule ? { workSchedule: body.workSchedule } : {}),
          },
        });
        await emitCoreEvent(
          tx,
          organizationEmployeeCreated,
          {
            organizationId: params.organizationId,
            resourceType: "employee",
            resourceId: created.id,
            resourceVersion: created.version,
          },
          { status: created.status, changed: [] },
        );
        await writeProductAudit(tx, {
          organizationId: params.organizationId,
          productId: product.id,
          actorAccountId: null,
          action: "employee.created",
          resourceType: "employee",
          resourceId: created.id,
          metadata: {},
          requestId: request.id,
        });
        return serializeEmployee({ ...created, account: null });
      };

      if (idempotencyKey === null) {
        const created = await withOrganization(db, params.organizationId, (tx) => runCreate(tx, getNow()));
        return reply.status(ROUTES.createHrEmployee.successStatus).send(send(request, created));
      }

      const routeParams =
        request.params && typeof request.params === "object" ? (request.params as Record<string, unknown>) : undefined;
      const outcome = await executeWithIdempotency({
        db,
        organizationId: params.organizationId,
        principal: clientPrincipal(machine.clientId),
        key: idempotencyKey,
        method: ROUTES.createHrEmployee.method,
        pathTemplate: ROUTES.createHrEmployee.path,
        body: request.body,
        params: routeParams,
        getNow,
        run: async (tx, now) => ({
          status: ROUTES.createHrEmployee.successStatus,
          body: send(request, await runCreate(tx, now)),
        }),
      });
      if (outcome.replayed) {
        void reply.header(IDEMPOTENCY_REPLAYED_HEADER, "true");
      }
      return reply.status(outcome.status).send(outcome.body);
    },
  });

  app.route({
    method: ROUTES.updateHrEmployee.method,
    url: toFastifyPath(ROUTES.updateHrEmployee.path),
    handler: async (request) => {
      const machine = await machineCaller(request, EMPLOYEES_SYNC_SCOPE);
      const params = parseInput(OrganizationIdParams.extend(EmployeeIdParams.shape), request.params);
      const product = await productForMachineClient(machine.clientId);
      const body = parseInput(HrUpdateEmployee, request.body);

      // Dostęp firmy sprawdzamy przed szukaniem pracownika, żeby produkt bez dostępu nie poznał, kto istnieje
      const updated = await withOrganization(db, params.organizationId, async (tx) => {
        await assertProductWriteAccess(tx, params.organizationId, product.id, getNow());
        return updateEmployeeRecord(tx, params.organizationId, params.employeeId, body, {
          authorize: async () => {},
          audit: async (employeeId, fields) => {
            await writeProductAudit(tx, {
              organizationId: params.organizationId,
              productId: product.id,
              actorAccountId: null,
              action: "employee.updated",
              resourceType: "employee",
              resourceId: employeeId,
              metadata: { fields },
              requestId: request.id,
            });
          },
        });
      });
      return send(request, updated);
    },
  });

  // ── Gotowe role produktu w zakresie zasobu (core:resource_roles.write, ADR-0109) ────────────────
  async function productForResourceRoles(clientId: string, productKey: string) {
    const product = await productForMachineClient(clientId);
    if (product.key !== productKey) {
      throw new ApiFailure(
        403,
        "PERMISSION_DENIED",
        "Ten klient nie może zarządzać przypisaniami ról wskazanego produktu",
      );
    }
    return product;
  }

  async function assertActiveOrganizationAccount(
    tx: Tx,
    organizationId: string,
    accountId: string,
    notFoundMessage: string,
    inactiveMessage: string,
  ): Promise<void> {
    // RLS już zawęża do firmy; jawny filtr to druga linia obrony na ścieżce nadawania uprawnień
    const account = await tx.account.findFirst({
      where: { id: accountId, organizationId },
      select: { id: true, status: true },
    });
    if (!account) {
      throw new ApiFailure(404, "NOT_FOUND", notFoundMessage);
    }
    if (account.status !== "ACTIVE") {
      throw new ApiFailure(409, "CONFLICT", inactiveMessage);
    }
  }

  function serializeProductResourceRoleAssignment(
    assignment: {
      id: string;
      accountId: string;
      scopeId: string | null;
      validUntil: Date | null;
      grantedByAccountId: string;
      createdAt: Date;
    },
    roleKey: string,
  ): ProductResourceRole {
    return {
      id: assignment.id,
      accountId: assignment.accountId,
      roleKey,
      resourceId: assignment.scopeId ?? "",
      validUntil: assignment.validUntil ? assignment.validUntil.toISOString() : null,
      grantedByAccountId: assignment.grantedByAccountId,
      createdAt: assignment.createdAt.toISOString(),
    };
  }

  function writeProductResourceRoleAudit(
    tx: Tx,
    input: {
      organizationId: string;
      productId: string;
      actorAccountId: string;
      action: "role.assigned" | "role.revoked";
      assignmentId: string;
      accountId: string;
      roleKey: string;
      resourceId: string | null;
      validUntil: Date | null;
      requestId: string;
    },
  ) {
    return writeProductAudit(tx, {
      organizationId: input.organizationId,
      productId: input.productId,
      actorAccountId: input.actorAccountId,
      action: input.action,
      resourceType: "role_assignment",
      resourceId: input.assignmentId,
      metadata: {
        accountId: input.accountId,
        roleKey: input.roleKey,
        scopeType: "RESOURCE",
        scopeId: input.resourceId,
        validUntil: input.validUntil ? input.validUntil.toISOString() : null,
      },
      requestId: input.requestId,
    });
  }

  app.route({
    method: ROUTES.listProductResourceRoles.method,
    url: toFastifyPath(ROUTES.listProductResourceRoles.path),
    handler: async (request) => {
      const machine = await machineCaller(request, RESOURCE_ROLES_WRITE_SCOPE);
      const params = parseInput(OrganizationProductParams, request.params);
      const query = parseInput(ListProductResourceRolesQuery, request.query);
      const product = await productForResourceRoles(machine.clientId, params.productKey);

      const rows = await withOrganization(db, params.organizationId, async (tx) => {
        await assertProductWriteAccess(tx, params.organizationId, product.id, getNow());
        return tx.roleAssignment.findMany({
          where: {
            organizationId: params.organizationId,
            scopeType: "RESOURCE",
            scopeId: query.resourceId,
            role: { productId: product.id, organizationId: null, key: { not: null } },
          },
          select: {
            id: true,
            accountId: true,
            scopeId: true,
            validUntil: true,
            grantedByAccountId: true,
            createdAt: true,
            role: { select: { key: true } },
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: MAX_PRODUCT_RESOURCE_ROLES_PER_RESOURCE,
        });
      });

      return sendList(
        request,
        rows.map((row) => serializeProductResourceRoleAssignment(row, row.role.key!)),
        null,
      );
    },
  });

  app.route({
    method: ROUTES.createProductResourceRole.method,
    url: toFastifyPath(ROUTES.createProductResourceRole.path),
    config: { idempotent: true },
    handler: async (request, reply) => {
      const machine = await machineCaller(request, RESOURCE_ROLES_WRITE_SCOPE);
      const idempotencyKey = parseIdempotencyKeyHeader(extractIdempotencyKeyHeader(request));
      const params = parseInput(OrganizationProductParams, request.params);
      const product = await productForResourceRoles(machine.clientId, params.productKey);

      const runCreate = async (tx: Tx, now: Date): Promise<ProductResourceRole> => {
        const body = parseInput(CreateProductResourceRole, request.body);
        await assertProductWriteAccess(tx, params.organizationId, product.id, now);

        const validUntil = body.validUntil ? new Date(body.validUntil) : null;
        if (validUntil && validUntil.getTime() <= now.getTime()) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Błędne dane wejściowe", [
            { field: "validUntil", message: "Data validUntil musi być w przyszłości" },
          ]);
        }

        const candidateRole = await tx.role.findFirst({
          where: {
            key: body.roleKey,
            productId: product.id,
            organizationId: null,
            archivedAt: null,
          },
          select: { id: true },
        });
        if (!candidateRole) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono gotowej roli tego produktu");
        }

        try {
          await lockRole(tx, candidateRole.id);
          const role = await tx.role.findFirst({
            where: {
              id: candidateRole.id,
              productId: product.id,
              organizationId: null,
              archivedAt: null,
            },
            select: {
              id: true,
              key: true,
              permissions: { select: { permission: { select: { productId: true, deprecatedAt: true } } } },
            },
          });
          if (!role || !role.key) {
            throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono gotowej roli tego produktu");
          }

          const hasForeignPermission = role.permissions.some(
            (rp) => rp.permission.deprecatedAt === null && rp.permission.productId !== product.id,
          );
          if (hasForeignPermission) {
            throw new ApiFailure(403, "PERMISSION_DENIED", "Rola zawiera uprawnienia spoza tego produktu");
          }

          await assertActiveOrganizationAccount(
            tx,
            params.organizationId,
            body.actorAccountId,
            "Nie znaleziono konta aktora",
            "Konto aktora nie jest aktywne",
          );
          if (body.accountId !== body.actorAccountId) {
            await assertActiveOrganizationAccount(
              tx,
              params.organizationId,
              body.accountId,
              "Nie znaleziono docelowego konta",
              "Docelowe konto nie jest aktywne",
            );
          }

          const appAccess = await tx.appAccess.findFirst({
            where: {
              organizationId: params.organizationId,
              accountId: body.accountId,
              productId: product.id,
              status: "ACTIVE",
            },
            select: { id: true },
          });
          if (!appAccess) {
            throw new ApiFailure(
              409,
              "APP_ACCESS_REQUIRED",
              "Ta osoba nie ma włączonej aplikacji; poproś administratora firmy o jej włączenie",
            );
          }

          await lockProductResourceRoles(tx, params.organizationId, product.id, body.resourceId);
          const existingCount = await tx.roleAssignment.count({
            where: {
              organizationId: params.organizationId,
              scopeType: "RESOURCE",
              scopeId: body.resourceId,
              role: { productId: product.id, organizationId: null, key: { not: null } },
            },
          });
          if (existingCount >= MAX_PRODUCT_RESOURCE_ROLES_PER_RESOURCE) {
            throw new ApiFailure(
              409,
              "CONFLICT",
              `Zasób może mieć co najwyżej ${MAX_PRODUCT_RESOURCE_ROLES_PER_RESOURCE} przypisań ról tego produktu`,
            );
          }

          const assignment = await tx.roleAssignment.create({
            data: {
              id: uuidv7(),
              organizationId: params.organizationId,
              accountId: body.accountId,
              roleId: role.id,
              scopeType: "RESOURCE",
              scopeId: body.resourceId,
              validFrom: null,
              validUntil,
              grantedByAccountId: body.actorAccountId,
            },
          });

          await bumpAuthzRevisions(tx, params.organizationId, { id: body.accountId });
          await writeProductResourceRoleAudit(tx, {
            organizationId: params.organizationId,
            productId: product.id,
            actorAccountId: body.actorAccountId,
            action: "role.assigned",
            assignmentId: assignment.id,
            accountId: assignment.accountId,
            roleKey: role.key,
            resourceId: assignment.scopeId,
            validUntil: assignment.validUntil,
            requestId: request.id,
          });

          return serializeProductResourceRoleAssignment(assignment, role.key);
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new ApiFailure(409, "CONFLICT", "To konto ma już przypisaną tę rolę na tym zasobie");
          }
          throw error;
        }
      };

      if (idempotencyKey === null) {
        const created = await withOrganization(db, params.organizationId, (tx) => runCreate(tx, getNow()));
        return reply.status(ROUTES.createProductResourceRole.successStatus).send(send(request, created));
      }

      const routeParams =
        request.params && typeof request.params === "object" ? (request.params as Record<string, unknown>) : undefined;
      const outcome = await executeWithIdempotency({
        db,
        organizationId: params.organizationId,
        principal: clientPrincipal(machine.clientId),
        key: idempotencyKey,
        method: ROUTES.createProductResourceRole.method,
        pathTemplate: ROUTES.createProductResourceRole.path,
        body: request.body,
        params: routeParams,
        getNow,
        run: async (tx, now) => ({
          status: ROUTES.createProductResourceRole.successStatus,
          body: send(request, await runCreate(tx, now)),
        }),
      });
      if (outcome.replayed) {
        void reply.header(IDEMPOTENCY_REPLAYED_HEADER, "true");
      }
      return reply.status(outcome.status).send(outcome.body);
    },
  });

  app.route({
    method: ROUTES.deleteProductResourceRole.method,
    url: toFastifyPath(ROUTES.deleteProductResourceRole.path),
    handler: async (request, reply) => {
      const machine = await machineCaller(request, RESOURCE_ROLES_WRITE_SCOPE);
      const params = parseInput(OrganizationProductAssignmentParams, request.params);
      const query = parseInput(DeleteProductResourceRoleQuery, request.query);
      const product = await productForResourceRoles(machine.clientId, params.productKey);

      await withOrganization(db, params.organizationId, async (tx) => {
        await assertProductWriteAccess(tx, params.organizationId, product.id, getNow());
        await assertActiveOrganizationAccount(
          tx,
          params.organizationId,
          query.actorAccountId,
          "Nie znaleziono konta aktora",
          "Konto aktora nie jest aktywne",
        );

        const assignment = await tx.roleAssignment.findFirst({
          where: {
            organizationId: params.organizationId,
            id: params.assignmentId,
            scopeType: "RESOURCE",
            role: { productId: product.id, organizationId: null, key: { not: null } },
          },
          select: {
            id: true,
            accountId: true,
            scopeId: true,
            validUntil: true,
            role: { select: { key: true } },
          },
        });
        if (!assignment) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przypisania roli");
        }

        const deleted = await tx.roleAssignment.deleteMany({ where: { id: assignment.id } });
        if (deleted.count === 0) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono przypisania roli");
        }

        await bumpAuthzRevisions(tx, params.organizationId, { id: assignment.accountId });
        await writeProductResourceRoleAudit(tx, {
          organizationId: params.organizationId,
          productId: product.id,
          actorAccountId: query.actorAccountId,
          action: "role.revoked",
          assignmentId: assignment.id,
          accountId: assignment.accountId,
          roleKey: assignment.role.key!,
          resourceId: assignment.scopeId,
          validUntil: assignment.validUntil,
          requestId: request.id,
        });
      });

      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.deleteProductResourceRoles.method,
    url: toFastifyPath(ROUTES.deleteProductResourceRoles.path),
    handler: async (request, reply) => {
      const machine = await machineCaller(request, RESOURCE_ROLES_WRITE_SCOPE);
      const params = parseInput(OrganizationProductParams, request.params);
      const query = parseInput(DeleteProductResourceRolesQuery, request.query);
      const product = await productForResourceRoles(machine.clientId, params.productKey);

      await withOrganization(db, params.organizationId, async (tx) => {
        await assertProductWriteAccess(tx, params.organizationId, product.id, getNow());
        await assertActiveOrganizationAccount(
          tx,
          params.organizationId,
          query.actorAccountId,
          "Nie znaleziono konta aktora",
          "Konto aktora nie jest aktywne",
        );

        await lockProductResourceRoles(tx, params.organizationId, product.id, query.resourceId);
        const assignments = await tx.roleAssignment.findMany({
          where: {
            organizationId: params.organizationId,
            scopeType: "RESOURCE",
            scopeId: query.resourceId,
            role: { productId: product.id, organizationId: null, key: { not: null } },
          },
          select: {
            id: true,
            accountId: true,
            scopeId: true,
            validUntil: true,
            role: { select: { key: true } },
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        if (assignments.length === 0) {
          return;
        }

        await tx.roleAssignment.deleteMany({
          where: { id: { in: assignments.map((assignment) => assignment.id) } },
        });

        const affectedAccountIds = [...new Set(assignments.map((assignment) => assignment.accountId))];
        await bumpAuthzRevisions(tx, params.organizationId, { id: { in: affectedAccountIds } });

        for (const assignment of assignments) {
          await writeProductResourceRoleAudit(tx, {
            organizationId: params.organizationId,
            productId: product.id,
            actorAccountId: query.actorAccountId,
            action: "role.revoked",
            assignmentId: assignment.id,
            accountId: assignment.accountId,
            roleKey: assignment.role.key!,
            resourceId: assignment.scopeId,
            validUntil: assignment.validUntil,
            requestId: request.id,
          });
        }
      });

      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.listProductDirectoryEmployees.method,
    url: toFastifyPath(ROUTES.listProductDirectoryEmployees.path),
    handler: async (request) => {
      const machine = await machineCaller(request, DIRECTORY_READ_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const page = parsePageQuery(request.query, DirectoryEmployeesFilter);
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może odczytywać katalogu wskazanego produktu",
      );

      const employeeIds = page.employeeId ? [...new Set(page.employeeId)] : undefined;
      const { rows, orgDefaultSchedule } = await withOrganization(db, page.organizationId, async (tx) => {
        const org = await assertProductReadsDirectory(tx, page.organizationId, product.id);
        const rows = await tx.employee.findMany({
          where: {
            ...(employeeIds ? { id: { in: employeeIds } } : {}),
            ...(page.afterId ? { id: { gt: page.afterId } } : {}),
          },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            status: true,
            workSchedule: true,
            account: { select: { id: true } },
          },
          orderBy: { id: "asc" },
          take: page.limit + 1,
        });
        return { rows, orgDefaultSchedule: serializeWorkSchedule(org.defaultWorkSchedule) };
      });

      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(
        request,
        items.map((row): DirectoryEmployee => {
          const schedule = serializeWorkSchedule(row.workSchedule);
          return {
            id: row.id,
            accountId: row.account?.id ?? null,
            firstName: row.firstName,
            lastName: row.lastName,
            status: row.status,
            workSchedule: schedule,
            effectiveWorkSchedule: effectiveWorkSchedule(schedule, orgDefaultSchedule),
          };
        }),
        nextCursor,
      );
    },
  });

  app.route({
    method: ROUTES.getProductDirectoryOrganization.method,
    url: toFastifyPath(ROUTES.getProductDirectoryOrganization.path),
    handler: async (request) => {
      const machine = await machineCaller(request, DIRECTORY_READ_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const query = parseInput(DirectoryOrganizationQuery, request.query ?? {});
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może odczytywać katalogu wskazanego produktu",
      );

      const organization = await withOrganization(db, query.organizationId, async (tx) => {
        await assertProductReadsDirectory(tx, query.organizationId, product.id);
        return tx.organization.findUniqueOrThrow({
          where: { id: query.organizationId },
          select: { id: true, name: true, status: true, timeZone: true, defaultWorkSchedule: true },
        });
      });

      return send(request, {
        id: organization.id,
        name: organization.name,
        status: organization.status,
        timeZone: organization.timeZone,
        defaultWorkSchedule: serializeWorkSchedule(organization.defaultWorkSchedule),
      } satisfies DirectoryOrganization);
    },
  });

  app.route({
    method: ROUTES.getProductDirectoryCalendar.method,
    url: toFastifyPath(ROUTES.getProductDirectoryCalendar.path),
    handler: async (request) => {
      const machine = await machineCaller(request, DIRECTORY_READ_SCOPE);
      const params = parseInput(ProductKeyParams, request.params);
      const query = parseInput(DirectoryCalendarQuery, request.query ?? {});
      const product = await requireProductForMachine(
        params.productKey,
        machine.clientId,
        "Ten klient nie może odczytywać katalogu wskazanego produktu",
      );

      const calendar = await withOrganization(db, query.organizationId, async (tx) => {
        await assertProductReadsDirectory(tx, query.organizationId, product.id);
        return getDirectoryCalendar(tx, query.organizationId, query.year);
      });

      return send(request, calendar);
    },
  });

  app.route({
    method: ROUTES.listEntitlements.method,
    url: toFastifyPath(ROUTES.listEntitlements.path),
    handler: async (request) => {
      const who = await caller(request);
      const page = parsePageQuery(request.query, ListEntitlementsFilter);
      const where = {
        ...(page.status ? { status: page.status } : {}),
        ...(page.afterId ? { id: { gt: page.afterId } } : {}),
      };
      const rows = await withOrganization(db, who.organizationId, (tx) =>
        tx.entitlement.findMany({
          ...(Object.keys(where).length > 0 ? { where } : {}),
          include: { product: { select: { key: true } } },
          orderBy: { id: "asc" },
          take: page.limit + 1,
        }),
      );
      const now = new Date();
      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(
        request,
        items.map((item) => serializeEntitlement(item, now)),
        nextCursor,
      );
    },
  });

  app.route({
    method: ROUTES.listAppAccess.method,
    url: toFastifyPath(ROUTES.listAppAccess.path),
    handler: async (request) => {
      const who = await caller(request);
      const page = parsePageQuery(request.query, ListAppAccessFilter);
      const rows = await withOrganization(db, who.organizationId, async (tx) => {
        const snapshot = await loadPermissionSnapshot(tx, who);
        const canViewAll = canViewAllAppAccess(snapshot);
        if (!canViewAll && page.accountId && page.accountId !== who.accountId) {
          return [];
        }
        const effectiveAccountId = canViewAll ? page.accountId : who.accountId;
        const where = {
          ...(effectiveAccountId ? { accountId: effectiveAccountId } : {}),
          ...(page.product !== undefined ? { product: { is: { key: page.product } } } : {}),
          ...(page.includeRevoked ? {} : { status: "ACTIVE" as const }),
          ...(page.afterId ? { id: { gt: page.afterId } } : {}),
        };
        return tx.appAccess.findMany({
          ...(Object.keys(where).length > 0 ? { where } : {}),
          include: { product: { select: { key: true } } },
          orderBy: { id: "asc" },
          take: page.limit + 1,
        });
      });
      const { items, nextCursor } = paginateRows(rows, page.limit);
      return sendList(request, items.map(serializeAppAccess), nextCursor);
    },
  });

  registerPostRoute(ROUTES.grantAppAccess, async ({ request, who, tx, now }) => {
    const body = parseInput(CreateAppAccess, request.body);

    try {
      const snapshot = await loadPermissionSnapshot(tx, who);
      if (!hasAnyAppAccessManagePermission(snapshot)) {
        throw new PermissionError(CORE_PERMISSIONS.keys["app_access.manage"]);
      }

      return serializeAppAccess(
        await grantAppAccessFor(tx, request, who, snapshot, now, { accountId: body.accountId, product: body.product }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiFailure(409, "CONFLICT", "To konto ma już włączony dostęp do tego produktu");
      }
      throw error;
    }
  });

  app.route({
    method: ROUTES.revokeAppAccess.method,
    url: toFastifyPath(ROUTES.revokeAppAccess.path),
    handler: async (request, reply) => {
      const who = await caller(request);
      const params = parseInput(AppAccessIdParams, request.params);

      await withOrganization(db, who.organizationId, async (tx) => {
        const snapshot = await loadPermissionSnapshot(tx, who);
        if (!hasAnyAppAccessManagePermission(snapshot)) {
          throw new PermissionError(CORE_PERMISSIONS.keys["app_access.manage"]);
        }

        const access = await tx.appAccess.findUnique({
          where: { id: params.appAccessId },
          select: {
            id: true,
            accountId: true,
            status: true,
            product: { select: { key: true } },
            account: {
              select: {
                employee: {
                  select: { unitMemberships: { select: { unitId: true } } },
                },
              },
            },
          },
        });
        if (!access) {
          throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dostępu do aplikacji");
        }

        const unitIds = access.account.employee.unitMemberships.map((m) => m.unitId);
        assertCanManageAppAccessForUnits(snapshot, unitIds);

        if (access.status === "REVOKED") {
          throw new ApiFailure(409, "CONFLICT", "Dostęp do aplikacji został już wyłączony");
        }

        await tx.appAccess.update({
          where: { id: access.id },
          data: { status: "REVOKED", revokedAt: new Date() },
        });

        const [revokedRevision] = await bumpAuthzRevisions(tx, who.organizationId, { id: access.accountId });
        if (revokedRevision) {
          await emitCoreEvent(
            tx,
            organizationAppAccessRevoked,
            {
              organizationId: who.organizationId,
              resourceType: "account",
              resourceId: access.accountId,
              resourceVersion: revokedRevision.authzRevision,
            },
            { productKey: access.product.key, authzRevision: revokedRevision.authzRevision },
          );
        }

        await writeAudit(tx, request, who, {
          action: "app_access.revoked",
          resourceType: "app_access",
          resourceId: access.id,
          metadata: {
            accountId: access.accountId,
            product: access.product.key,
          },
        });
      });

      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.listAuditLog.method,
    url: toFastifyPath(ROUTES.listAuditLog.path),
    handler: async (request) => {
      const who = await caller(request);
      const query = parseInput(ListAuditLogQuery, request.query ?? {});
      let cursor: AuditLogCursor | undefined;
      if (query.cursor !== undefined) {
        try {
          cursor = decodeAuditCursor(query.cursor);
        } catch (error) {
          if (error instanceof AuditCursorError) {
            throw new ApiFailure(422, "VALIDATION_FAILED", "Błędne dane wejściowe", [
              { field: "cursor", message: error.message },
            ]);
          }
          throw error;
        }
      }

      const currentTime = getNow();
      const { items, nextCursor } = await withOrganization(db, who.organizationId, async (tx) => {
        const snapshot = await loadPermissionSnapshot(tx, who);
        assertCorePermission(snapshot, CORE_PERMISSIONS.keys["audit.read"], {});
        return listAuditLogEntries(tx, {
          organizationId: who.organizationId,
          query,
          ...(cursor ? { cursor } : {}),
          now: currentTime,
        });
      });

      return sendList(request, items, nextCursor);
    },
  });

  app.route({
    method: ROUTES.sendNotification.method,
    url: toFastifyPath(ROUTES.sendNotification.path),
    config: { idempotent: true },
    handler: async (request, reply) => {
      const machine = await machineCaller(request, NOTIFICATIONS_SEND_SCOPE);
      const idempotencyKey = parseIdempotencyKeyHeader(extractIdempotencyKeyHeader(request));
      const params = parseInput(OrganizationIdParams, request.params);

      const product = await db.product.findUnique({
        where: { registrationClientId: machine.clientId },
        select: { id: true, key: true, name: true, phoneClientId: true },
      });
      if (!product) {
        throw new ApiFailure(403, "PERMISSION_DENIED", "Ten klient nie jest przypisany do żadnego produktu");
      }

      const runSend = async (tx: Tx, now: Date) => {
        const body = parseInput(CreateNotification, request.body);
        const categoryDef = getNotificationCategory(body.category);
        if (!categoryDef) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Nieznana kategoria powiadomień", [
            { field: "category", message: "Nieznana kategoria powiadomień" },
          ]);
        }
        if (categoryDef.channel !== "notifications" || categoryDef.product !== product.key) {
          throw new ApiFailure(403, "PERMISSION_DENIED", "Ten produkt nie może wysyłać powiadomień w tej kategorii");
        }
        if (body.push && !categoryDef.push) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Ta kategoria nie ma powiadomień na telefon", [
            { field: "push", message: "Ta kategoria nie ma powiadomień na telefon" },
          ]);
        }

        let canonicalActionUrl: string | null = null;
        if (body.actionUrl !== undefined && body.actionUrl !== null) {
          const oauthClient = await tx.authOAuthClient.findUnique({
            where: { clientId: machine.clientId },
            select: { uri: true },
          });
          canonicalActionUrl = validateActionUrlOrigin(body.actionUrl, oauthClient?.uri ?? null);
        }

        return createNotification(tx, {
          organizationId: params.organizationId,
          productId: product.id,
          productKey: product.key,
          category: categoryDef.key,
          recipientAccountId: body.recipientAccountId,
          title: body.title,
          body: body.body,
          actionUrl: canonicalActionUrl,
          push:
            pushEnabled && body.push && product.phoneClientId
              ? { ...body.push, phoneClientId: product.phoneClientId }
              : null,
          now: customNow ? now : undefined,
        });
      };

      const wakeWorkers = ({ queued, pushQueued }: CreateNotificationOutcome) => {
        if (queued) mailOutboxWorker?.wake();
        if (pushQueued) pushOutboxWorker?.wake();
      };

      if (idempotencyKey === null) {
        const created = await withOrganization(db, params.organizationId, (tx) => runSend(tx, getNow()));
        wakeWorkers(created);
        return reply.status(ROUTES.sendNotification.successStatus).send(send(request, created.result));
      }

      const routeParams =
        request.params && typeof request.params === "object" ? (request.params as Record<string, unknown>) : undefined;
      let created = null as CreateNotificationOutcome | null;
      const outcome = await executeWithIdempotency({
        db,
        organizationId: params.organizationId,
        principal: clientPrincipal(machine.clientId),
        key: idempotencyKey,
        method: ROUTES.sendNotification.method,
        pathTemplate: ROUTES.sendNotification.path,
        body: request.body,
        params: routeParams,
        getNow,
        run: async (tx, now) => {
          created = await runSend(tx, now);
          return {
            status: ROUTES.sendNotification.successStatus,
            body: send(request, created.result),
          };
        },
      });

      if (outcome.replayed) {
        void reply.header(IDEMPOTENCY_REPLAYED_HEADER, "true");
      } else if (created) {
        wakeWorkers(created);
      }
      return reply.status(outcome.status).send(outcome.body);
    },
  });

  app.route({
    method: ROUTES.listMyNotificationPreferences.method,
    url: toFastifyPath(ROUTES.listMyNotificationPreferences.path),
    handler: async (request) => {
      const who = await caller(request);
      const now = getNow();
      const items = await withOrganization(db, who.organizationId, (tx) =>
        listNotificationPreferencesForAccount(tx, {
          organizationId: who.organizationId,
          accountId: who.accountId,
          now,
        }),
      );
      return send(request, items);
    },
  });

  app.route({
    method: ROUTES.updateMyNotificationPreference.method,
    url: toFastifyPath(ROUTES.updateMyNotificationPreference.path),
    handler: async (request) => {
      const who = await caller(request);
      const rawCategory = (request.params as { category?: unknown } | undefined)?.category;
      if (typeof rawCategory !== "string" || !rawCategory) {
        throw new ApiFailure(422, "VALIDATION_FAILED", "Nieznana kategoria powiadomień", [
          { field: "category", message: "Nieznana kategoria powiadomień" },
        ]);
      }
      const body = parseInput(UpdateNotificationPreference, request.body);
      const now = getNow();
      const updated = await withOrganization(db, who.organizationId, (tx) =>
        updateNotificationPreferenceForAccount(tx, {
          organizationId: who.organizationId,
          accountId: who.accountId,
          category: rawCategory,
          enabled: body.enabled,
          pushEnabled: body.pushEnabled,
          now,
          auditMeta: auditMetaFromRequest(request),
          source: "api",
        }),
      );
      return send(request, updated);
    },
  });

  registerPostRoute(ROUTES.registerMyPushDevice, async ({ request, who, tx }) =>
    registerPushDevice(tx, who, parseInput(RegisterPushDevice, request.body)),
  );

  app.route({
    method: ROUTES.removeMyPushDevice.method,
    url: toFastifyPath(ROUTES.removeMyPushDevice.path),
    handler: async (request, reply) => {
      const who = await caller(request);
      const { deviceId } = parseInput(PushDeviceIdParams, request.params);
      await withOrganization(db, who.organizationId, (tx) => removePushDevice(tx, who, deviceId));
      return reply.status(204).send();
    },
  });

  app.route({
    method: ROUTES.getUnsubscribeNotificationPage.method,
    url: toFastifyPath(ROUTES.getUnsubscribeNotificationPage.path),
    handler: async (request, reply) => {
      const rawToken = (request.params as { token?: unknown } | undefined)?.token;
      if (typeof rawToken !== "string" || !rawToken) {
        return reply.status(404).headers(UNSUBSCRIBE_HTML_HEADERS).send(renderUnsubscribeInvalidHtml());
      }
      try {
        const context = await inspectUnsubscribeToken(db, {
          token: rawToken,
          secret: getUnsubscribeSecret(),
        });
        const actionPath = `${ROUTES.getUnsubscribeNotificationPage.path.replace("{token}", encodeURIComponent(rawToken))}`;
        return reply
          .status(200)
          .headers(UNSUBSCRIBE_HTML_HEADERS)
          .send(
            renderUnsubscribeConfirmHtml({
              categoryName: context.categoryName,
              organizationName: context.organizationName,
              actionPath,
            }),
          );
      } catch (error) {
        if (error instanceof NotificationError && error.status === 404) {
          return reply.status(404).headers(UNSUBSCRIBE_HTML_HEADERS).send(renderUnsubscribeInvalidHtml());
        }
        throw error;
      }
    },
  });

  app.route({
    method: ROUTES.unsubscribeNotification.method,
    url: toFastifyPath(ROUTES.unsubscribeNotification.path),
    handler: async (request, reply) => {
      const wantsHtml = acceptsHtml(request.headers.accept);
      const rawToken = (request.params as { token?: unknown } | undefined)?.token;
      if (typeof rawToken !== "string" || !rawToken) {
        if (wantsHtml) {
          return reply.status(404).headers(UNSUBSCRIBE_HTML_HEADERS).send(renderUnsubscribeInvalidHtml());
        }
        throw new ApiFailure(404, "NOT_FOUND", "Nieprawidłowy link wypisania z powiadomień");
      }
      try {
        const result = await unsubscribeNotificationByToken(db, {
          token: rawToken,
          secret: getUnsubscribeSecret(),
          now: getNow(),
          auditMeta: auditMetaFromRequest(request),
        });
        if (wantsHtml) {
          return reply
            .status(200)
            .headers(UNSUBSCRIBE_HTML_HEADERS)
            .send(renderUnsubscribeDoneHtml({ categoryName: result.categoryName }));
        }
        return send(request, { category: result.category, enabled: result.enabled });
      } catch (error) {
        if (wantsHtml && error instanceof NotificationError && error.status === 404) {
          return reply.status(404).headers(UNSUBSCRIBE_HTML_HEADERS).send(renderUnsubscribeInvalidHtml());
        }
        throw error;
      }
    },
  });

  if (verifyOperatorToken) {
    registerAdminRoutes(app, {
      db,
      verifyOperatorToken,
      getNow,
      wakeMailWorker: () => mailOutboxWorker?.wake(),
      requireStorage: requireExportStorage,
      invoiceSettings,
    });
  }

  return app;
}
