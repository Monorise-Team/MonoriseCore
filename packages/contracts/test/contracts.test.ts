import { describe, expect, it } from "vitest";
import {
  AcceptInvitationRequest,
  AccessTokenClaims,
  ApiErrorBody,
  ApiErrorResponse,
  ApiListMeta,
  apiListSuccessSchema,
  ApiMeta,
  apiErrorSchema,
  apiSuccessSchema,
  AppAccess,
  AUDIT_LOG_RETENTION_DAYS,
  AUDIT_LOG_RETENTION_MS,
  AUDIT_WRITE_SCOPE,
  AuditActorType,
  AuditLogEntry,
  canManageOrganizationAssignments,
  billingInvoiceCreated,
  canManageOrganizationSnapshot,
  CORE_EVENT_CATALOG,
  CreateDataExportFile,
  DATA_EXPORT_MAX_FILE_BYTES,
  DataExport,
  organizationDataDeletionRequested,
  organizationDataExportRequested,
  CORE_PERMISSIONS,
  CORE_ROLE_TEMPLATES,
  CopyRole,
  CreateAppAccess,
  CreateEmployee,
  CreateInvitation,
  CreateNotification,
  CreateOrganizationDomain,
  CreateProductAuditEntry,
  CreateProductResourceRole,
  CreateRole,
  CreateRoleAssignment,
  CreateRoleFromScratch,
  CreateUnit,
  DEFAULT_ORGANIZATION_TIME_ZONE,
  DEFAULT_PAGE_LIMIT,
  DeleteProductResourceRoleQuery,
  DeleteProductResourceRolesQuery,
  DIRECTORY_READ_SCOPE,
  DirectoryEmployee,
  DirectoryOrganization,
  DomainName,
  Employee,
  ERROR_CODES,
  DirectoryUnitMember,
  effectiveWorkSchedule,
  emailDomain,
  Entitlement,
  EVENTS_PUBLISH_SCOPE,
  EVENTS_READ_SCOPE,
  EventSource,
  getNotificationCategory,
  Health,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_TTL_HOURS,
  IDEMPOTENCY_KEY_TTL_MS,
  IDEMPOTENCY_REPLAYED_HEADER,
  IdempotencyKeyHeader,
  Invitation,
  InvitationDelivery,
  InvitationStatus,
  INVITATION_TTL_DAYS,
  INVITATION_TTL_MS,
  isFreeEmailDomain,
  isValidIanaTimeZone,
  ListAuditLogQuery,
  ListProductResourceRolesQuery,
  MachineTokenClaims,
  MailDeliveryStatus,
  MAX_ORGANIZATION_DOMAINS,
  MAX_PAGE_LIMIT,
  MAX_PERMISSION_MANIFEST_ENTRIES,
  MAX_PRODUCT_AUDIT_METADATA_BYTES,
  MAX_PRODUCT_EVENT_DATA_BYTES,
  MAX_PUBLISH_PRODUCT_EVENTS,
  Me,
  NOTIFICATION_BODY_MAX_LENGTH,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_KEYS,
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
  normalizeEmail,
  Organization,
  OrganizationDomain,
  OrganizationOwner,
  organizationAccountActivated,
  organizationAccountDeactivated,
  organizationAccountInvited,
  organizationAccountReactivated,
  organizationAppAccessGranted,
  organizationAppAccessRevoked,
  organizationCalendarUpdated,
  organizationEmployeeAnonymized,
  organizationEmployeeCreated,
  organizationEmployeeUpdated,
  organizationUnitArchived,
  organizationUnitCreated,
  organizationUnitMemberAdded,
  organizationUnitMemberRemoved,
  organizationUnitUpdated,
  organizationUpdated,
  PageQuery,
  Permission,
  PERMISSIONS_READ_SCOPE,
  PERMISSIONS_REGISTER_SCOPE,
  PermissionSnapshot,
  ProductAuditLogResult,
  ProductEvent,
  ProductKey,
  ProductResourceRole,
  PublishProductEventsRequest,
  PublishProductEventsResult,
  PutUnitMember,
  RegisterPermissionsRequest,
  RegisterPermissionsResult,
  RegisterRoleTemplatesRequest,
  RegisterRoleTemplatesResult,
  RESOURCE_ROLES_WRITE_SCOPE,
  ResourceRoleId,
  Role,
  RoleAssignment,
  RoleTemplateKey,
  SetOrganizationMfaRequirement,
  SignUpRequest,
  TimeZone,
  TransferOrganizationOwner,
  Unit,
  UnitMember,
  UnsubscribeNotificationResult,
  UpdateEmployee,
  UpdateNotificationPreference,
  UpdateOrganization,
  UpdateRole,
  UpdateUnit,
  VerifyOrganizationDomain,
  WORK_SCHEDULE_FULL_TIME_MINUTES,
  WORK_SCHEDULE_MAX_DAY_MINUTES,
  WorkSchedule,
  workScheduleEquals,
  workScheduleFte,
  workScheduleWeeklyMinutes,
} from "../src/index.js";

const UUID_1 = "0193a5b2-7c3d-7e4f-8a1b-2c3d4e5f6a7b";
const UUID_2 = "0193a5b2-7c3d-7e4f-8a1b-2c3d4e5f6a7c";
const UUID_3 = "0193a5b2-7c3d-7e4f-8a1b-2c3d4e5f6a7d";

describe("adresy e-mail", () => {
  it("rozpoznaje domenę i normalizuje adres", () => {
    expect(emailDomain("Anna.Kowalska@Acme.COM")).toBe("acme.com");
    expect(normalizeEmail("  Anna@Acme.com ")).toBe("anna@acme.com");
  });

  it("odrzuca darmowe skrzynki, polskie, nowe domeny i ich subdomeny", () => {
    for (const domain of [
      "gmail.com",
      "WP.pl",
      "onet.pl",
      "interia.pl",
      "o2.pl",
      "pm.me",
      "tuta.com",
      "tutanota.com",
      "mail.gmail.com",
      "sub.a.proton.me",
      "mail.wp.pl",
      "  team.pm.me  ",
      "desk.tuta.com",
      "legacy.tutanota.com",
    ]) {
      expect(isFreeEmailDomain(domain), `Powinno odrzucić ${domain}`).toBe(true);
    }
    for (const allowed of ["acme.com", "notgmail.com", "my-tuta.com", "fpm.me", "company-wp.pl"]) {
      expect(isFreeEmailDomain(allowed), `Powinno przepuścić ${allowed}`).toBe(false);
    }
  });
});

describe("uprawnienia core.organization.manage", () => {
  const now = new Date("2026-11-26T12:00:00.000Z");

  it("przyznaje dostęp Ownerowi lub kontu z aktywnym zakresem ORGANIZATION, odrzuca UNIT/RESOURCE, wygasłe i wycofane", () => {
    expect(
      canManageOrganizationAssignments({
        accountId: UUID_1,
        organizationId: UUID_2,
        isOwner: true,
        authzRevision: 0,
        assignments: [],
        now,
      }),
    ).toBe(true);

    expect(
      canManageOrganizationAssignments({
        accountId: UUID_1,
        organizationId: UUID_2,
        isOwner: false,
        authzRevision: 0,
        assignments: [
          {
            scopeType: "ORGANIZATION",
            scopeId: null,
            validFrom: null,
            validUntil: null,
            role: {
              archivedAt: null,
              permissions: [{ permission: { key: CORE_PERMISSIONS.keys["organization.manage"], deprecatedAt: null } }],
            },
          },
        ],
        now,
      }),
    ).toBe(true);

    // Zakres UNIT lub RESOURCE nie wystarcza dla operacji na poziomie całej firmy
    for (const scope of [
      { scopeType: "UNIT" as const, scopeId: UUID_3 },
      { scopeType: "RESOURCE" as const, scopeId: "res_1" },
    ]) {
      expect(
        canManageOrganizationAssignments({
          accountId: UUID_1,
          organizationId: UUID_2,
          isOwner: false,
          authzRevision: 0,
          assignments: [
            {
              ...scope,
              validFrom: null,
              validUntil: null,
              role: {
                archivedAt: null,
                permissions: [
                  { permission: { key: CORE_PERMISSIONS.keys["organization.manage"], deprecatedAt: null } },
                ],
              },
            },
          ],
          now,
        }),
      ).toBe(false);
    }

    // Zarchiwizowana rola, wycofane uprawnienie, wygasłe lub przyszłe przypisanie -> false
    const deniedCases = [
      {
        role: {
          archivedAt: new Date("2026-11-25T00:00:00.000Z"),
          permissions: [{ permission: { key: CORE_PERMISSIONS.keys["organization.manage"], deprecatedAt: null } }],
        },
        validFrom: null,
        validUntil: null,
      },
      {
        role: {
          archivedAt: null,
          permissions: [
            {
              permission: {
                key: CORE_PERMISSIONS.keys["organization.manage"],
                deprecatedAt: new Date("2026-11-25T00:00:00.000Z"),
              },
            },
          ],
        },
        validFrom: null,
        validUntil: null,
      },
      {
        role: {
          archivedAt: null,
          permissions: [{ permission: { key: CORE_PERMISSIONS.keys["organization.manage"], deprecatedAt: null } }],
        },
        validFrom: null,
        validUntil: new Date("2026-11-26T11:59:59.000Z"),
      },
      {
        role: {
          archivedAt: null,
          permissions: [{ permission: { key: CORE_PERMISSIONS.keys["organization.manage"], deprecatedAt: null } }],
        },
        validFrom: new Date("2026-11-26T12:00:01.000Z"),
        validUntil: null,
      },
    ];
    for (const c of deniedCases) {
      expect(
        canManageOrganizationAssignments({
          accountId: UUID_1,
          organizationId: UUID_2,
          isOwner: false,
          authzRevision: 0,
          assignments: [{ scopeType: "ORGANIZATION", scopeId: null, ...c }],
          now,
        }),
      ).toBe(false);
    }

    // Bezpośrednia ocena gotowej migawki
    expect(
      canManageOrganizationSnapshot(
        {
          accountId: UUID_1,
          organizationId: UUID_2,
          authzRevision: 1,
          isOwner: false,
          products: ["core"],
          grants: [
            {
              permission: CORE_PERMISSIONS.keys["organization.manage"],
              scope: { type: "ORGANIZATION" },
              validFrom: null,
              validUntil: null,
            },
          ],
          units: [],
        },
        now,
      ),
    ).toBe(true);
  });
});

describe("kontrakty", () => {
  it("wymaga hasła co najmniej 12 znaków przy zakładaniu firmy", () => {
    const base = { organizationName: "Acme", firstName: "Anna", lastName: "Kowalska", email: "anna@acme.com" };
    expect(SignUpRequest.safeParse({ ...base, password: "krótkie" }).success).toBe(false);
    expect(SignUpRequest.safeParse({ ...base, password: "długie-hasło-123" }).success).toBe(true);
  });

  it("token zawiera firmę, pracownika i rewizję uprawnień", () => {
    const claims = AccessTokenClaims.parse({
      iss: "https://auth.monorise.studio",
      sub: UUID_1,
      aud: "https://api.monorise.studio",
      org_id: UUID_2,
      employee_id: UUID_3,
      authz_rev: 0,
      iat: 1,
      exp: 2,
    });
    expect(claims.amr).toEqual([]);
  });

  it("waliduje kopertę sukcesu i błędu zgodnie ze standardem API", () => {
    const okSchema = apiSuccessSchema(Health);
    expect(okSchema.parse({ data: { status: "ok" }, meta: { requestId: "req_123" }, error: null })).toEqual({
      data: { status: "ok" },
      meta: { requestId: "req_123" },
      error: null,
    });
    expect(okSchema.safeParse({ data: { status: "fail" }, meta: { requestId: "req_123" }, error: null }).success).toBe(
      false,
    );

    const err = {
      data: null,
      meta: ApiMeta.parse({ requestId: "req_456" }),
      error: ApiErrorBody.parse({
        code: "UNAUTHENTICATED",
        message: "Brak tokenu dostępu",
        details: [],
      }),
    };
    expect(ApiErrorResponse.parse(err)).toEqual(err);
    expect(apiErrorSchema().safeParse({ ...err, error: { ...err.error, code: "UNKNOWN_CODE" } }).success).toBe(false);
  });

  it("waliduje schematy pracowników, jednostek, członkostw i Me z isOwner", () => {
    expect(
      CreateEmployee.parse({
        firstName: " Anna ",
        lastName: " Nowak ",
        workEmail: "anna@acme.test",
        jobTitle: "Magazyn",
      }),
    ).toEqual({ firstName: "Anna", lastName: "Nowak", workEmail: "anna@acme.test", jobTitle: "Magazyn" });
    expect(CreateEmployee.safeParse({ firstName: "   ", lastName: "Nowak" }).success).toBe(false);

    expect(
      UpdateEmployee.parse({
        firstName: " Jan ",
        lastName: " Kowalski ",
        workEmail: "Jan.Kowalski@Acme.test",
        jobTitle: " Kierownik ",
      }),
    ).toEqual({
      firstName: "Jan",
      lastName: "Kowalski",
      workEmail: "Jan.Kowalski@Acme.test",
      jobTitle: "Kierownik",
    });
    expect(UpdateEmployee.parse({ jobTitle: null, workEmail: null })).toEqual({ jobTitle: null, workEmail: null });
    expect(UpdateEmployee.safeParse({}).success).toBe(false);
    expect(UpdateEmployee.safeParse({ firstName: "   " }).success).toBe(false);
    expect(UpdateEmployee.safeParse({ lastName: "" }).success).toBe(false);
    expect(UpdateEmployee.safeParse({ jobTitle: "   " }).success).toBe(false);
    expect(UpdateEmployee.safeParse({ workEmail: "nie-email" }).success).toBe(false);
    expect(UpdateEmployee.safeParse({ firstName: "Jan", status: "FORMER" }).success).toBe(false);

    expect(CreateUnit.parse({ name: " Kraków ", type: "BRANCH" })).toEqual({ name: "Kraków", type: "BRANCH" });
    expect(CreateUnit.parse({ name: "Magazyn", type: "TEAM", parentId: UUID_1 })).toEqual({
      name: "Magazyn",
      type: "TEAM",
      parentId: UUID_1,
    });
    expect(CreateUnit.safeParse({ name: "Kraków", type: "OFFICE" }).success).toBe(false);

    expect(UpdateUnit.safeParse({}).success).toBe(false);
    expect(UpdateUnit.parse({ parentId: null })).toEqual({ parentId: null });
    expect(UpdateUnit.parse({ name: "Oddział Kraków", status: "ARCHIVED" })).toEqual({
      name: "Oddział Kraków",
      status: "ARCHIVED",
    });

    // Stan konta: null bez konta, zaproszone konto ma INVITED, nieznany stan jest odrzucany
    const marek = {
      id: UUID_2,
      accountId: null,
      firstName: "Marek",
      lastName: "Nowak",
      workEmail: null,
      jobTitle: null,
      workSchedule: null,
      status: "ACTIVE",
    };
    expect(Employee.parse({ ...marek, accountStatus: null }).accountStatus).toBeNull();
    expect(Employee.parse({ ...marek, accountId: UUID_1, accountStatus: "INVITED" }).accountStatus).toBe("INVITED");
    expect(Employee.safeParse({ ...marek, accountStatus: "BLOCKED" }).success).toBe(false);
    expect(Employee.safeParse(marek).success).toBe(false);

    expect(PutUnitMember.parse({ role: "LEADER" })).toEqual({ role: "LEADER" });
    expect(PutUnitMember.safeParse({ role: "OWNER" }).success).toBe(false);

    expect(
      Unit.parse({
        id: UUID_1,
        parentId: null,
        name: "Kraków",
        type: "BRANCH",
        status: "ACTIVE",
        createdAt: "2026-11-24T12:00:00.000Z",
        updatedAt: "2026-11-24T12:00:00.000Z",
      }).parentId,
    ).toBeNull();

    expect(
      UnitMember.parse({
        unitId: UUID_1,
        employeeId: UUID_2,
        role: "MEMBER",
        joinedAt: "2026-11-24T12:00:00.000Z",
        employee: {
          id: UUID_2,
          accountId: UUID_1,
          accountStatus: "ACTIVE",
          firstName: "Anna",
          lastName: "Nowak",
          workEmail: "anna@acme.test",
          jobTitle: null,
          workSchedule: { "1": 480, "2": 480, "3": 480, "4": 480, "5": 480 },
          status: "ACTIVE",
        },
      }).role,
    ).toBe("MEMBER");

    expect(
      Me.parse({
        account: { id: UUID_1, email: "anna@acme.test", status: "ACTIVE", isOwner: true },
        employee: {
          id: UUID_2,
          accountId: UUID_1,
          accountStatus: "ACTIVE",
          firstName: "Anna",
          lastName: "Nowak",
          workEmail: "anna@acme.test",
          jobTitle: null,
          workSchedule: { "1": 480, "2": 480, "3": 480, "4": 480, "5": 480 },
          effectiveWorkSchedule: { "1": 480, "2": 480, "3": 480, "4": 480, "5": 480 },
          status: "ACTIVE",
        },
        organization: {
          id: UUID_3,
          name: "Acme",
          status: "ACTIVE",
          timeZone: "Europe/Warsaw",
          defaultWorkSchedule: null,
        },
        apps: { products: ["kivotasks", "timotime"], portal: true },
      }).account.isOwner,
    ).toBe(true);
  });

  it("waliduje parametry stronicowania i kopertę listy z nextCursor", () => {
    expect(PageQuery.parse({})).toEqual({ limit: DEFAULT_PAGE_LIMIT });
    expect(PageQuery.parse({ limit: "25", cursor: "abc_123" })).toEqual({ limit: 25, cursor: "abc_123" });
    expect(PageQuery.safeParse({ limit: String(MAX_PAGE_LIMIT + 1) }).success).toBe(false);
    expect(PageQuery.safeParse({ limit: "0" }).success).toBe(false);
    expect(PageQuery.safeParse({ limit: "" }).success).toBe(false);
    expect(PageQuery.safeParse({ limit: "1.5" }).success).toBe(false);
    expect(PageQuery.safeParse({ cursor: "" }).success).toBe(false);

    const listSchema = apiListSuccessSchema(Health);
    expect(
      listSchema.parse({
        data: { status: "ok" },
        meta: ApiListMeta.parse({ requestId: "req_123", nextCursor: null }),
        error: null,
      }).meta.nextCursor,
    ).toBeNull();
  });

  it("definiuje uprawnienia Core i waliduje schematy rejestru oraz tokenu maszynowego", () => {
    expect(CORE_PERMISSIONS.product).toBe("core");
    expect(CORE_PERMISSIONS.manifest.map((entry) => entry.key)).toEqual([
      "core.structure.manage",
      "core.employees.manage",
      "core.roles.manage",
      "core.roles.assign",
      "core.app_access.manage",
      "core.audit.read",
      "core.organization.manage",
      "core.billing.read",
      "core.billing.manage",
    ]);
    expect(RegisterPermissionsRequest.parse(CORE_PERMISSIONS.manifest)).toHaveLength(9);
    expect(PERMISSIONS_READ_SCOPE).toBe("core:permissions.read");

    expect(ProductKey.safeParse("timotime").success).toBe(true);
    expect(ProductKey.safeParse("TimoTime").success).toBe(false);
    expect(ProductKey.safeParse("timo_time").success).toBe(false);

    expect(RegisterPermissionsRequest.safeParse([]).success).toBe(false);
    const tooMany = Array.from({ length: MAX_PERMISSION_MANIFEST_ENTRIES + 1 }, (_, i) => ({
      key: `timotime.item_${i}.read`,
      description: `Pozycja ${i}`,
    }));
    expect(RegisterPermissionsRequest.safeParse(tooMany).success).toBe(false);

    expect(
      RegisterPermissionsResult.parse({
        added: ["timotime.leave.approve"],
        updated: [],
        deprecated: [],
        restored: [],
        unchanged: 2,
      }).unchanged,
    ).toBe(2);

    expect(
      Permission.parse({
        key: "core.roles.manage",
        product: null,
        description: "Tworzenie i zmiana ról firmy",
        deprecated: false,
      }).product,
    ).toBeNull();

    const machine = MachineTokenClaims.parse({
      iss: "https://auth.monorise.studio",
      sub: "timotime-web",
      aud: "https://api.monorise.studio",
      client_id: "timotime-web",
      scope: PERMISSIONS_REGISTER_SCOPE,
      iat: 1,
      exp: 2,
    });
    expect(machine.client_id).toBe("timotime-web");
    expect(machine.scope).toBe("core:permissions.register");

    // Token użytkownika z org_id nie przechodzi walidacji tokenu maszynowego
    expect(
      MachineTokenClaims.safeParse({
        iss: "https://auth.monorise.studio",
        sub: UUID_1,
        aud: "https://api.monorise.studio",
        client_id: "timotime-web",
        org_id: UUID_2,
        scope: PERMISSIONS_REGISTER_SCOPE,
        iat: 1,
        exp: 2,
      }).success,
    ).toBe(false);
  });

  it("waliduje schematy ról, szablonów, przypisań i przekazania Ownera", () => {
    expect(CORE_ROLE_TEMPLATES.map(({ key }) => key)).toEqual(["core.company_admin", "core.billing"]);
    expect(CORE_ROLE_TEMPLATES[0]?.permissions).toEqual(CORE_PERMISSIONS.manifest.map((p) => p.key));
    expect(CORE_ROLE_TEMPLATES[0]?.permissions).toContain("core.organization.manage");

    expect(RoleTemplateKey.safeParse("core.company_admin").success).toBe(true);
    expect(RoleTemplateKey.safeParse("timotime.manager").success).toBe(true);
    expect(RoleTemplateKey.safeParse("invalid").success).toBe(false);

    expect(
      RegisterRoleTemplatesRequest.parse([
        {
          key: "timotime.manager",
          name: " Kierownik ",
          description: " Zatwierdza czas ",
          permissions: ["timotime.entries.read", "timotime.entries.approve"],
        },
      ])[0]?.name,
    ).toBe("Kierownik");
    expect(
      RegisterRoleTemplatesRequest.safeParse([
        { key: "timotime.dup", name: "A", permissions: ["timotime.entries.read"] },
        { key: "timotime.dup", name: "B", permissions: ["timotime.entries.read"] },
      ]).success,
    ).toBe(false);
    expect(
      RegisterRoleTemplatesRequest.safeParse([
        { key: "timotime.manager", name: "A", permissions: ["timotime.entries.read", "timotime.entries.read"] },
      ]).success,
    ).toBe(false);

    expect(
      RegisterRoleTemplatesResult.parse({
        added: ["timotime.manager"],
        updated: [],
        archived: [],
        restored: [],
        unchanged: 0,
      }).added,
    ).toEqual(["timotime.manager"]);

    expect(
      CreateRoleFromScratch.parse({
        name: " Kierownik ",
        product: "timotime",
        permissions: ["timotime.entries.read"],
      }).name,
    ).toBe("Kierownik");
    expect(CopyRole.parse({ copyFromRoleId: UUID_1, name: "Moja rola" }).copyFromRoleId).toBe(UUID_1);
    expect(
      CreateRole.safeParse({
        copyFromRoleId: UUID_1,
        product: "timotime",
        permissions: ["timotime.entries.read"],
      }).success,
    ).toBe(false);
    expect(UpdateRole.safeParse({}).success).toBe(false);
    expect(UpdateRole.parse({ name: "Nowa nazwa" }).name).toBe("Nowa nazwa");

    expect(
      Role.parse({
        id: UUID_1,
        key: "core.company_admin",
        product: null,
        name: "Administrator firmy",
        description: null,
        isTemplate: true,
        copiedFromRoleId: null,
        archivedAt: null,
        permissions: ["core.roles.manage"],
        createdAt: "2026-11-24T12:00:00.000Z",
        updatedAt: "2026-11-24T12:00:00.000Z",
      }).isTemplate,
    ).toBe(true);

    expect(
      CreateRoleAssignment.parse({
        accountId: UUID_1,
        roleId: UUID_2,
        scopeType: "ORGANIZATION",
      }).scopeType,
    ).toBe("ORGANIZATION");
    expect(
      CreateRoleAssignment.safeParse({
        accountId: UUID_1,
        roleId: UUID_2,
        scopeType: "ORGANIZATION",
        scopeId: UUID_3,
      }).success,
    ).toBe(false);
    expect(
      CreateRoleAssignment.safeParse({
        accountId: UUID_1,
        roleId: UUID_2,
        scopeType: "UNIT",
      }).success,
    ).toBe(false);
    expect(
      CreateRoleAssignment.safeParse({
        accountId: UUID_1,
        roleId: UUID_2,
        scopeType: "UNIT",
        scopeId: "not-a-uuid",
      }).success,
    ).toBe(false);
    expect(
      CreateRoleAssignment.parse({
        accountId: UUID_1,
        roleId: UUID_2,
        scopeType: "UNIT",
        scopeId: UUID_3,
        validFrom: "2026-11-24T00:00:00.000Z",
        validUntil: "2026-12-01T00:00:00.000Z",
      }).scopeId,
    ).toBe(UUID_3);
    expect(
      CreateRoleAssignment.safeParse({
        accountId: UUID_1,
        roleId: UUID_2,
        scopeType: "ORGANIZATION",
        validFrom: "2026-12-10T00:00:00.000Z",
        validUntil: "2026-12-01T00:00:00.000Z",
      }).success,
    ).toBe(false);

    expect(
      RoleAssignment.parse({
        id: UUID_1,
        accountId: UUID_2,
        roleId: UUID_3,
        scopeType: "RESOURCE",
        scopeId: "proj_1",
        validFrom: null,
        validUntil: null,
        grantedByAccountId: UUID_2,
        createdAt: "2026-11-24T12:00:00.000Z",
      }).scopeId,
    ).toBe("proj_1");

    expect(TransferOrganizationOwner.parse({ accountId: UUID_1 }).accountId).toBe(UUID_1);
    expect(OrganizationOwner.parse({ ownerAccountId: UUID_1 }).ownerAccountId).toBe(UUID_1);
  });

  it("waliduje schematy firmy i zarządzania domenami", () => {
    expect(MAX_ORGANIZATION_DOMAINS).toBe(20);

    expect(DomainName.parse("  ACME.EU  ")).toBe("acme.eu");
    expect(DomainName.parse("sub.acme-group.co.uk")).toBe("sub.acme-group.co.uk");
    expect(DomainName.parse("a.pl")).toBe("a.pl");
    for (const invalid of [
      "",
      "a.b",
      "localhost",
      "-acme.eu",
      "acme-.eu",
      "acme..eu",
      "acme.123",
      "https://acme.eu",
      "anna@acme.eu",
      `${"a".repeat(64)}.eu`,
      `${"a.".repeat(127)}eu`,
    ]) {
      expect(DomainName.safeParse(invalid).success, `Powinno odrzucić domenę "${invalid}"`).toBe(false);
    }

    expect(UpdateOrganization.parse({ name: "  Acme Europe Sp. z o.o.  " })).toEqual({
      name: "Acme Europe Sp. z o.o.",
    });
    expect(UpdateOrganization.safeParse({ name: "A" }).success).toBe(false);
    expect(UpdateOrganization.safeParse({ name: "   " }).success).toBe(false);
    expect(UpdateOrganization.safeParse({ name: "a".repeat(121) }).success).toBe(false);
    expect(UpdateOrganization.safeParse({ name: "Acme", status: "ACTIVE" }).success).toBe(false);

    expect(CreateOrganizationDomain.parse({ domain: "  Acme.EU " })).toEqual({ domain: "acme.eu" });
    expect(CreateOrganizationDomain.safeParse({ domain: "acme.eu", isPrimary: true }).success).toBe(false);

    expect(VerifyOrganizationDomain.parse({})).toEqual({});
    expect(VerifyOrganizationDomain.parse({ trustLocally: true })).toEqual({ trustLocally: true });
    expect(VerifyOrganizationDomain.parse({ trustLocally: false })).toEqual({ trustLocally: false });
    expect(VerifyOrganizationDomain.safeParse({ trustLocally: "1" }).success).toBe(false);
    expect(VerifyOrganizationDomain.safeParse({ extra: true }).success).toBe(false);

    const parsedDomain = OrganizationDomain.parse({
      id: UUID_1,
      domain: "acme.eu",
      status: "PENDING",
      isPrimary: false,
      verifiedAt: null,
      lastCheckedAt: null,
      verificationTxtName: "_monorise-verification.acme.eu",
      verificationTxtValue: "monorise-verification=abc",
    });
    expect(parsedDomain.verificationTxtName).toBe("_monorise-verification.acme.eu");

    const parsedOrg = Organization.parse({
      id: UUID_2,
      name: "Acme",
      status: "ACTIVE",
      timeZone: "Europe/Warsaw",
      defaultWorkSchedule: { "1": 480, "2": 480, "3": 480, "4": 480, "5": 480 },
      mfaRequiredForAll: true,
      deletionScheduledAt: null,
      domains: [parsedDomain],
      createdAt: "2026-11-26T10:00:00.000Z",
    });
    expect(parsedOrg.domains).toHaveLength(1);
    expect(parsedOrg.mfaRequiredForAll).toBe(true);
    expect(SetOrganizationMfaRequirement.safeParse({ requiredForAll: true }).success).toBe(true);
    expect(SetOrganizationMfaRequirement.safeParse({ requiredForAll: "tak" }).success).toBe(false);
    expect(SetOrganizationMfaRequirement.safeParse({ requiredForAll: true, extra: 1 }).success).toBe(false);
    expect(parsedOrg.timeZone).toBe("Europe/Warsaw");
    expect(parsedOrg.defaultWorkSchedule).toEqual({ "1": 480, "2": 480, "3": 480, "4": 480, "5": 480 });
  });

  it("waliduje schematy dostępu do produktów, aplikacji i migawki uprawnień", () => {
    expect(
      Entitlement.parse({
        id: UUID_1,
        product: "timotime",
        planId: null,
        sourceType: "MANUAL",
        status: "ACTIVE",
        isActive: true,
        startsAt: "2026-11-24T12:00:00.000Z",
        endsAt: null,
        suspendedReason: null,
        createdAt: "2026-11-24T12:00:00.000Z",
        updatedAt: "2026-11-24T12:00:00.000Z",
      }).isActive,
    ).toBe(true);

    expect(CreateAppAccess.parse({ accountId: UUID_1, product: "timotime" })).toEqual({
      accountId: UUID_1,
      product: "timotime",
    });
    expect(CreateAppAccess.safeParse({ accountId: "bad", product: "timotime" }).success).toBe(false);

    expect(
      AppAccess.parse({
        id: UUID_1,
        accountId: UUID_2,
        product: "timotime",
        status: "ACTIVE",
        grantedByAccountId: UUID_3,
        createdAt: "2026-11-24T12:00:00.000Z",
        revokedAt: null,
      }).status,
    ).toBe("ACTIVE");

    expect(
      PermissionSnapshot.parse({
        accountId: UUID_1,
        organizationId: UUID_2,
        authzRevision: 3,
        isOwner: false,
        products: ["timotime"],
        grants: [
          {
            permission: "timotime.entries.approve",
            scope: { type: "UNIT", unitId: UUID_3 },
            validFrom: null,
            validUntil: null,
          },
        ],
        units: [{ id: UUID_3, parentId: null }],
      }).products,
    ).toEqual(["timotime"]);

    expect(DIRECTORY_READ_SCOPE).toBe("core:directory.read");
    expect(
      DirectoryUnitMember.parse({
        unitId: UUID_1,
        employeeId: UUID_2,
        accountId: UUID_3,
        role: "LEADER",
        workSchedule: { "1": 480, "2": 480 },
        effectiveWorkSchedule: { "1": 480, "2": 480 },
      }),
    ).toMatchObject({
      accountId: UUID_3,
      workSchedule: { "1": 480, "2": 480 },
      effectiveWorkSchedule: { "1": 480, "2": 480 },
    });
    expect(
      DirectoryEmployee.parse({
        id: UUID_1,
        accountId: null,
        firstName: "Anna",
        lastName: "Nowak",
        status: "ACTIVE",
        workSchedule: null,
        effectiveWorkSchedule: { "1": 480, "2": 480, "3": 480, "4": 480, "5": 480 },
      }),
    ).toMatchObject({
      accountId: null,
      workSchedule: null,
      effectiveWorkSchedule: { "1": 480, "2": 480, "3": 480, "4": 480, "5": 480 },
    });
    expect(
      DirectoryOrganization.parse({
        id: UUID_2,
        name: "Acme",
        status: "ACTIVE",
        timeZone: "Europe/Warsaw",
        defaultWorkSchedule: null,
      }),
    ).toEqual({
      id: UUID_2,
      name: "Acme",
      status: "ACTIVE",
      timeZone: "Europe/Warsaw",
      defaultWorkSchedule: null,
    });
  });

  it("waliduje schematy zaproszeń pracowników i aktywacji konta", () => {
    expect(INVITATION_TTL_DAYS).toBe(7);
    expect(INVITATION_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(InvitationStatus.parse("PENDING")).toBe("PENDING");
    expect(MailDeliveryStatus.parse("PENDING")).toBe("PENDING");
    expect(MailDeliveryStatus.parse("SENT")).toBe("SENT");
    expect(MailDeliveryStatus.parse("FAILED")).toBe("FAILED");
    expect(MailDeliveryStatus.parse("CANCELLED")).toBe("CANCELLED");

    expect(
      InvitationDelivery.parse({
        status: null,
        attempts: 0,
        lastAttemptAt: null,
        sentAt: null,
      }),
    ).toEqual({
      status: null,
      attempts: 0,
      lastAttemptAt: null,
      sentAt: null,
    });
    expect(
      InvitationDelivery.safeParse({
        status: "SENT",
        attempts: -1,
        lastAttemptAt: null,
        sentAt: null,
      }).success,
    ).toBe(false);

    expect(
      CreateInvitation.parse({
        email: "jan@acme.com",
        firstName: " Jan ",
        lastName: " Kowalski ",
      }),
    ).toEqual({
      email: "jan@acme.com",
      firstName: "Jan",
      lastName: "Kowalski",
    });

    expect(CreateInvitation.parse({ email: "jan@acme.com", employeeId: UUID_1 })).toEqual({
      email: "jan@acme.com",
      employeeId: UUID_1,
    });

    expect(CreateInvitation.safeParse({ email: "jan@acme.com" }).success).toBe(false);
    expect(CreateInvitation.safeParse({ email: "jan@acme.com", firstName: "Jan" }).success).toBe(false);
    expect(CreateInvitation.safeParse({ email: "jan@acme.com", lastName: "Kowalski" }).success).toBe(false);
    expect(CreateInvitation.safeParse({ email: "nie-email", employeeId: UUID_1 }).success).toBe(false);

    // Zaproszenie z ustawieniami (ADR-0118): dział, wymiar pracy, aplikacje i role
    expect(
      CreateInvitation.parse({
        email: "jan@acme.com",
        employeeId: UUID_1,
        unitIds: [UUID_2],
        workSchedule: { "1": 360, "2": 360, "3": 360, "4": 360, "5": 360 },
        apps: ["timotime", "kivotasks"],
        roleAssignments: [
          { roleId: UUID_3, scopeType: "UNIT", scopeId: UUID_2 },
          { roleId: UUID_1, scopeType: "ORGANIZATION" },
        ],
      }).roleAssignments,
    ).toHaveLength(2);
    const base = { email: "jan@acme.com", employeeId: UUID_1 };
    expect(CreateInvitation.safeParse({ ...base, apps: ["Nie Produkt"] }).success).toBe(false);
    expect(CreateInvitation.safeParse({ ...base, unitIds: ["nie-uuid"] }).success).toBe(false);
    expect(
      CreateInvitation.safeParse({ ...base, roleAssignments: [{ roleId: UUID_3, scopeType: "UNIT" }] }).success,
    ).toBe(false);
    expect(
      CreateInvitation.safeParse({
        ...base,
        roleAssignments: [{ roleId: UUID_3, scopeType: "ORGANIZATION", scopeId: UUID_2 }],
      }).success,
    ).toBe(false);
    expect(
      CreateInvitation.safeParse({
        ...base,
        roleAssignments: [{ roleId: UUID_3, scopeType: "RESOURCE", scopeId: "x" }],
      }).success,
    ).toBe(false);

    expect(
      Invitation.parse({
        id: UUID_1,
        accountId: UUID_2,
        employeeId: UUID_3,
        email: "jan@acme.com",
        status: "PENDING",
        expiresAt: "2026-12-02T12:00:00.000Z",
        invitedByAccountId: null,
        acceptedAt: null,
        delivery: {
          status: "PENDING",
          attempts: 0,
          lastAttemptAt: null,
          sentAt: null,
        },
        createdAt: "2026-11-25T12:00:00.000Z",
        updatedAt: "2026-11-25T12:00:00.000Z",
      }).invitedByAccountId,
    ).toBeNull();

    expect(AcceptInvitationRequest.safeParse({ token: "abc", password: "za-krotkie" }).success).toBe(false);
    expect(AcceptInvitationRequest.safeParse({ token: "", password: "dlugie-haslo-123" }).success).toBe(false);
    expect(AcceptInvitationRequest.parse({ token: " token-123 ", password: "dlugie-haslo-123" })).toEqual({
      token: "token-123",
      password: "dlugie-haslo-123",
    });
  });

  it("waliduje nagłówek Idempotency-Key i stałe czasu życia", () => {
    expect(IDEMPOTENCY_KEY_HEADER).toBe("Idempotency-Key");
    expect(IDEMPOTENCY_REPLAYED_HEADER).toBe("Idempotency-Replayed");
    expect(IDEMPOTENCY_KEY_MAX_LENGTH).toBe(255);
    expect(IDEMPOTENCY_KEY_TTL_HOURS).toBe(24);
    expect(IDEMPOTENCY_KEY_TTL_MS).toBe(24 * 60 * 60 * 1000);

    expect(IdempotencyKeyHeader.parse("a")).toBe("a");
    expect(IdempotencyKeyHeader.parse(UUID_1)).toBe(UUID_1);
    expect(IdempotencyKeyHeader.parse("a".repeat(255))).toBe("a".repeat(255));
    expect(IdempotencyKeyHeader.parse("key with space")).toBe("key with space");

    expect(IdempotencyKeyHeader.safeParse("").success).toBe(false);
    expect(IdempotencyKeyHeader.safeParse("   ").success).toBe(false);
    expect(IdempotencyKeyHeader.safeParse(" leading").success).toBe(false);
    expect(IdempotencyKeyHeader.safeParse("trailing ").success).toBe(false);
    expect(IdempotencyKeyHeader.safeParse("a".repeat(256)).success).toBe(false);
    expect(IdempotencyKeyHeader.safeParse("bad\tkey").success).toBe(false);
    expect(IdempotencyKeyHeader.safeParse("bad\nkey").success).toBe(false);
    expect(IdempotencyKeyHeader.safeParse("bad\x7fkey").success).toBe(false);
    expect(IdempotencyKeyHeader.safeParse("klucz-ą").success).toBe(false);
  });

  it("waliduje schematy dziennika zdarzeń firmy i parametry zapytania", () => {
    expect(AUDIT_LOG_RETENTION_DAYS).toBe(730);
    expect(AUDIT_LOG_RETENTION_MS).toBe(730 * 24 * 60 * 60 * 1000);

    for (const actorType of ["ACCOUNT", "OPERATOR", "SYSTEM", "PRODUCT"]) {
      expect(AuditActorType.parse(actorType)).toBe(actorType);
    }
    expect(AuditActorType.safeParse("ADMIN").success).toBe(false);

    expect(
      ListAuditLogQuery.parse({
        limit: "25",
        actorAccountId: UUID_1,
        actorType: "ACCOUNT",
        action: " role.assigned ",
        resourceType: " role_assignment ",
        resourceId: ` ${UUID_2} `,
        from: "2026-11-01T00:00:00.000Z",
        to: "2026-11-26T23:59:59.000Z",
      }),
    ).toEqual({
      limit: 25,
      actorAccountId: UUID_1,
      actorType: "ACCOUNT",
      action: "role.assigned",
      resourceType: "role_assignment",
      resourceId: UUID_2,
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-11-26T23:59:59.000Z",
    });

    expect(ListAuditLogQuery.parse({})).toEqual({ limit: DEFAULT_PAGE_LIMIT });
    expect(ListAuditLogQuery.safeParse({ limit: MAX_PAGE_LIMIT + 1 }).success).toBe(false);
    expect(ListAuditLogQuery.safeParse({ limit: 0 }).success).toBe(false);
    expect(ListAuditLogQuery.safeParse({ actorAccountId: "not-a-uuid" }).success).toBe(false);
    expect(ListAuditLogQuery.safeParse({ actorType: "UNKNOWN" }).success).toBe(false);
    expect(ListAuditLogQuery.safeParse({ action: "   " }).success).toBe(false);
    expect(ListAuditLogQuery.safeParse({ from: "2026-11-26" }).success).toBe(false);

    const invertedRange = ListAuditLogQuery.safeParse({
      from: "2026-11-26T12:00:00.000Z",
      to: "2026-11-26T11:59:59.000Z",
    });
    expect(invertedRange.success).toBe(false);
    if (!invertedRange.success) {
      expect(invertedRange.error.issues[0]?.path).toEqual(["to"]);
    }

    expect(
      ListAuditLogQuery.safeParse({
        from: "2026-11-26T12:00:00.000Z",
        to: "2026-11-26T12:00:00.000Z",
      }).success,
    ).toBe(true);

    const entry = AuditLogEntry.parse({
      id: UUID_1,
      actorType: "ACCOUNT",
      actorAccountId: UUID_2,
      actorDisplayName: "Anna Kowalska",
      product: "timotime",
      productName: "TimoTime",
      action: "app_access.revoked",
      actionLabel: "Wyłączono dostęp do aplikacji",
      resourceType: "app_access",
      resourceId: UUID_3,
      metadata: { product: "timotime", accountId: UUID_2 },
      ipAddress: "127.0.0.1",
      userAgent: "MonorisePortal/1.0",
      requestId: "req_1234567890abcdef",
      supportAccessGrantId: null,
      createdAt: "2026-11-26T14:05:00.000Z",
    });
    expect(entry.actorDisplayName).toBe("Anna Kowalska");
    expect(entry.product).toBe("timotime");
    expect(entry.productName).toBe("TimoTime");
  });

  it("definiuje stały katalog kategorii powiadomień, zakres i schematy API (ADR-0048)", () => {
    expect(NOTIFICATIONS_SEND_SCOPE).toBe("core:notifications.send");
    expect(NOTIFICATION_TITLE_MAX_LENGTH).toBe(200);
    expect(NOTIFICATION_BODY_MAX_LENGTH).toBe(4000);

    expect(NOTIFICATION_CATEGORY_KEYS).toEqual([
      "security",
      "account",
      "billing",
      "timotime.reminders",
      "timotime.reports",
      "kivotasks.assignments",
      "kivotasks.mentions",
      "kivotasks.comments",
      "kivotasks.deadlines",
      "kivotasks.sla",
      "avenmail.alerts",
      "hirahr.leave",
      "fynrafinance.expenses",
      "fynrafinance.budgets",
    ]);
    expect(NOTIFICATION_CATEGORIES).toHaveLength(14);
    expect(getNotificationCategory("billing")).toMatchObject({
      product: null,
      channel: "notifications",
      optional: true,
    });
    for (const key of ["kivotasks.mentions", "kivotasks.comments", "kivotasks.deadlines", "kivotasks.sla"]) {
      expect(getNotificationCategory(key)).toMatchObject({
        product: "kivotasks",
        channel: "notifications",
        optional: true,
      });
    }
    expect(getNotificationCategory("timotime.reports")).toMatchObject({
      product: "timotime",
      channel: "notifications",
      optional: true,
    });
    expect(getNotificationCategory("fynrafinance.budgets")).toMatchObject({
      product: "fynrafinance",
      channel: "notifications",
      optional: true,
    });
    expect(getNotificationCategory("fynrafinance.expenses")).toMatchObject({
      product: "fynrafinance",
      channel: "notifications",
      optional: true,
    });
    expect(getNotificationCategory("hirahr.leave")).toMatchObject({
      product: "hirahr",
      channel: "notifications",
      optional: true,
    });
    expect(getNotificationCategory("avenmail.alerts")).toMatchObject({
      product: "avenmail",
      channel: "notifications",
      optional: true,
    });

    expect(getNotificationCategory("security")).toMatchObject({
      key: "security",
      product: null,
      channel: "login",
      optional: false,
    });
    expect(getNotificationCategory("account")).toMatchObject({
      key: "account",
      product: null,
      channel: "login",
      optional: false,
    });
    expect(getNotificationCategory("timotime.reminders")).toMatchObject({
      key: "timotime.reminders",
      product: "timotime",
      channel: "notifications",
      optional: true,
    });
    expect(getNotificationCategory("kivotasks.assignments")).toMatchObject({
      key: "kivotasks.assignments",
      product: "kivotasks",
      channel: "notifications",
      optional: true,
    });
    expect(getNotificationCategory("unknown.category")).toBeUndefined();

    expect(NotificationCategoryKey.safeParse("timotime.reminders").success).toBe(true);
    expect(NotificationCategoryKey.safeParse("other.category").success).toBe(false);
    expect(NotificationMailChannel.parse("login")).toBe("login");
    expect(NotificationMailChannel.parse("notifications")).toBe("notifications");
    expect(NotificationChannel.parse("EMAIL")).toBe("EMAIL");
    expect(NotificationChannel.parse("PUSH")).toBe("PUSH");
    expect(NotificationStatus.parse("QUEUED")).toBe("QUEUED");
    expect(NotificationSkipReason.parse("PREFERENCE_OFF")).toBe("PREFERENCE_OFF");
    expect(NotificationSkipReason.parse("NO_ACCESS")).toBe("NO_ACCESS");

    expect(
      CreateNotification.parse({
        recipientAccountId: UUID_1,
        category: "kivotasks.assignments",
        title: "  Przypisano zadanie KT-12  ",
        body: "  Anna przypisała Ci zadanie.\nSprawdź szczegóły.  ",
        actionUrl: "https://kivotasks.monorise.studio/issues/KT-12",
      }),
    ).toEqual({
      recipientAccountId: UUID_1,
      category: "kivotasks.assignments",
      title: "Przypisano zadanie KT-12",
      body: "Anna przypisała Ci zadanie.\nSprawdź szczegóły.",
      actionUrl: "https://kivotasks.monorise.studio/issues/KT-12",
    });

    expect(
      CreateNotification.parse({
        recipientAccountId: UUID_1,
        category: "timotime.reminders",
        title: "Uzupełnij czas pracy",
        body: "Brakuje wpisu za piątek.",
      }),
    ).toEqual({
      recipientAccountId: UUID_1,
      category: "timotime.reminders",
      title: "Uzupełnij czas pracy",
      body: "Brakuje wpisu za piątek.",
    });

    expect(
      CreateNotification.safeParse({
        recipientAccountId: UUID_1,
        category: "timotime.reminders",
        title: "   ",
        body: "Treść",
      }).success,
    ).toBe(false);
    expect(
      CreateNotification.safeParse({
        recipientAccountId: UUID_1,
        category: "timotime.reminders",
        title: "Linia 1\nLinia 2",
        body: "Treść",
      }).success,
    ).toBe(false);
    expect(
      CreateNotification.safeParse({
        recipientAccountId: UUID_1,
        category: "timotime.reminders",
        title: "a".repeat(201),
        body: "Treść",
      }).success,
    ).toBe(false);
    expect(
      CreateNotification.safeParse({
        recipientAccountId: UUID_1,
        category: "timotime.reminders",
        title: "Tytuł",
        body: "b".repeat(4001),
      }).success,
    ).toBe(false);
    expect(
      CreateNotification.safeParse({
        recipientAccountId: UUID_1,
        category: "timotime.reminders",
        title: "Tytuł",
        body: "Treść",
        actionUrl: "not-a-url",
      }).success,
    ).toBe(false);
    for (const unsafeUrl of [
      "https://kivotasks.monorise.studio\\@evil.example/x",
      "https://kivotasks.monorise.studio/issues/KT 1",
      " https://kivotasks.monorise.studio/issues/KT-1",
      "https://kivotasks.monorise.studio/issues/KT-1\u0000",
      "https://kivotasks.monorise.studio/issues/KT-1\t",
    ]) {
      expect(
        CreateNotification.safeParse({
          recipientAccountId: UUID_1,
          category: "timotime.reminders",
          title: "Tytuł",
          body: "Treść",
          actionUrl: unsafeUrl,
        }).success,
        `Powinno odrzucić ${JSON.stringify(unsafeUrl)}`,
      ).toBe(false);
    }
    expect(
      CreateNotification.safeParse({
        recipientAccountId: UUID_1,
        category: "timotime.reminders",
        title: "Tytuł",
        body: "Treść",
        extra: true,
      }).success,
    ).toBe(false);

    expect(NotificationResult.parse({ id: UUID_1, status: "QUEUED", skipReason: null })).toEqual({
      id: UUID_1,
      status: "QUEUED",
      skipReason: null,
    });
    expect(NotificationResult.parse({ id: UUID_1, status: "SKIPPED", skipReason: "PREFERENCE_OFF" })).toEqual({
      id: UUID_1,
      status: "SKIPPED",
      skipReason: "PREFERENCE_OFF",
    });

    expect(
      NotificationPreference.parse({
        category: "security",
        product: null,
        channel: "login",
        optional: false,
        name: "Bezpieczeństwo",
        description: "Wiadomości dotyczące bezpieczeństwa konta.",
        enabled: true,
        pushEnabled: null,
      }).optional,
    ).toBe(false);

    expect(UpdateNotificationPreference.parse({ enabled: false })).toEqual({ enabled: false });
    expect(UpdateNotificationPreference.safeParse({ enabled: "false" }).success).toBe(false);
    expect(UpdateNotificationPreference.safeParse({ enabled: false, extra: 1 }).success).toBe(false);
    expect(UpdateNotificationPreference.parse({ pushEnabled: false })).toEqual({ pushEnabled: false });
    expect(UpdateNotificationPreference.safeParse({}).success).toBe(false);

    // Push (ADR-0124): na start pięć kategorii KivoTasks, treść w jednej linii i ścieżka tylko wewnątrz aplikacji
    expect(NOTIFICATION_CATEGORIES.filter((category) => category.push).map((category) => category.key)).toEqual([
      "kivotasks.assignments",
      "kivotasks.mentions",
      "kivotasks.comments",
      "kivotasks.deadlines",
      "kivotasks.sla",
    ]);
    const push = { body: "Nowe zadanie dla Ciebie: MAG-12", path: "/issues/MAG-12" };
    expect(NotificationPush.parse(push)).toEqual(push);
    for (const wrong of [
      { body: " " },
      { body: "dwie\nlinie" },
      { body: "a".repeat(201) },
      { path: "issues/MAG-12" },
      { path: "//zlo.test/x" },
      { path: "/\\zlo.test" },
      { path: "https://zlo.test" },
      { path: "/a b" },
      { path: `/${"a".repeat(512)}` },
    ]) {
      expect(NotificationPush.safeParse({ ...push, ...wrong }).success, JSON.stringify(wrong).slice(0, 60)).toBe(false);
    }

    expect(UnsubscribeNotificationResult.parse({ category: "timotime.reminders", enabled: false })).toEqual({
      category: "timotime.reminders",
      enabled: false,
    });
    expect(UnsubscribeNotificationResult.safeParse({ category: "timotime.reminders", enabled: true }).success).toBe(
      false,
    );
  });

  it("waliduje harmonogram pracy (WorkSchedule), wylicza minuty tygodniowe i FTE oraz strefę czasową firmy (TimeZone)", () => {
    expect(DEFAULT_ORGANIZATION_TIME_ZONE).toBe("Europe/Warsaw");
    expect(WORK_SCHEDULE_MAX_DAY_MINUTES).toBe(1440);
    expect(WORK_SCHEDULE_FULL_TIME_MINUTES).toBe(2400);

    const annaFullTime = { "1": 480, "2": 480, "3": 480, "4": 480, "5": 480 };
    const janPartTime = { "1": 240, "2": 240, "3": 240 };

    expect(WorkSchedule.parse(annaFullTime)).toEqual(annaFullTime);
    expect(WorkSchedule.parse(janPartTime)).toEqual(janPartTime);
    expect(WorkSchedule.parse({})).toEqual({});
    expect(WorkSchedule.parse({ "1": 0, "7": 1440 })).toEqual({ "1": 0, "7": 1440 });

    // Pomocniki FTE i sumy tygodniowej
    expect(workScheduleWeeklyMinutes(annaFullTime)).toBe(2400);
    expect(workScheduleFte(annaFullTime)).toBe(1);
    expect(workScheduleWeeklyMinutes(janPartTime)).toBe(720);
    expect(workScheduleFte(janPartTime)).toBe(0.3);
    expect(workScheduleWeeklyMinutes({})).toBe(0);
    expect(workScheduleFte({})).toBe(0);
    expect(workScheduleWeeklyMinutes(null)).toBeNull();
    expect(workScheduleFte(null)).toBeNull();
    expect(workScheduleWeeklyMinutes(undefined)).toBeNull();
    expect(workScheduleFte(undefined)).toBeNull();

    // Porównywanie harmonogramów niezależnie od kolejności kluczy
    expect(workScheduleEquals(null, null)).toBe(true);
    expect(workScheduleEquals(null, {})).toBe(false);
    expect(workScheduleEquals({ "1": 480, "2": 240 }, { "2": 240, "1": 480 })).toBe(true);
    expect(workScheduleEquals({ "1": 480 }, { "1": 240 })).toBe(false);
    expect(workScheduleEquals({ "1": 0 }, {})).toBe(false);

    // Niepoprawne harmonogramy: klucz 0, klucz 8, obcy klucz, >1440, <0, ułamek, string, null w polu dnia, tablica, prymityw
    for (const badSchedule of [
      { "0": 480 },
      { "8": 480 },
      { monday: 480 },
      { "1": -1 },
      { "1": 1441 },
      { "1": 480.5 },
      { "1": "480" },
      { "1": null },
      { "1": true },
      [480, 480],
      480,
      "480",
      null,
    ]) {
      expect(
        WorkSchedule.safeParse(badSchedule).success,
        `Powinno odrzucić harmonogram ${JSON.stringify(badSchedule)}`,
      ).toBe(false);
    }

    // UpdateEmployee akceptuje workSchedule (obiekt albo null)
    expect(UpdateEmployee.parse({ workSchedule: annaFullTime })).toEqual({ workSchedule: annaFullTime });
    expect(UpdateEmployee.parse({ workSchedule: null })).toEqual({ workSchedule: null });
    expect(UpdateEmployee.safeParse({ workSchedule: { "0": 480 } }).success).toBe(false);
    expect(UpdateEmployee.safeParse({ workSchedule: [480] }).success).toBe(false);

    // Poprawne strefy IANA
    for (const validTz of [
      "Europe/Warsaw",
      "  Europe/London  ",
      "America/New_York",
      "Asia/Tokyo",
      "UTC",
      "Etc/UTC",
      "Europe/Kyiv",
    ]) {
      const parsed = TimeZone.safeParse(validTz);
      expect(parsed.success, `Powinno przyjąć strefę "${validTz}"`).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toBe(validTz.trim());
        expect(isValidIanaTimeZone(parsed.data)).toBe(true);
      }
    }

    // Niepoprawne strefy czasowe
    for (const badTz of [
      "",
      "   ",
      "Mars/Olympus",
      "Europe/Nowhere",
      "+02:00",
      "-05:00",
      "GMT+2",
      "EST",
      "CET",
      "europe/warsaw",
      "Europe/warsaw",
    ]) {
      expect(TimeZone.safeParse(badTz).success, `Powinno odrzucić strefę "${badTz}"`).toBe(false);
    }

    // Efektywny harmonogram: własny pracownika -> domyślny firmy -> null
    const companyDefault = { "1": 480, "2": 480, "3": 480, "4": 480, "5": 480 };
    // Jan z własnym harmonogramem zachowuje swój mimo domyślnego harmonogramu firmy
    expect(effectiveWorkSchedule(janPartTime, companyDefault)).toEqual(janPartTime);
    // Anna bez indywidualnego harmonogramu dostaje domyślny harmonogram firmy
    expect(effectiveWorkSchedule(null, companyDefault)).toEqual(companyDefault);
    expect(effectiveWorkSchedule(undefined, companyDefault)).toEqual(companyDefault);
    // Jawny pusty harmonogram pracownika {} nie spada do domyślnego firmy
    expect(effectiveWorkSchedule({}, companyDefault)).toEqual({});
    // Oba nieustawione -> null
    expect(effectiveWorkSchedule(null, null)).toBeNull();
    expect(effectiveWorkSchedule(undefined, undefined)).toBeNull();

    // UpdateOrganization akceptuje samo name, samo timeZone, samo defaultWorkSchedule (obiekt albo null), dowolną kombinację; odrzuca {} i błędne wartości
    expect(UpdateOrganization.parse({ timeZone: "  America/New_York " })).toEqual({ timeZone: "America/New_York" });
    expect(UpdateOrganization.parse({ defaultWorkSchedule: companyDefault })).toEqual({
      defaultWorkSchedule: companyDefault,
    });
    expect(UpdateOrganization.parse({ defaultWorkSchedule: null })).toEqual({ defaultWorkSchedule: null });
    expect(UpdateOrganization.parse({ name: "Acme", timeZone: "UTC", defaultWorkSchedule: janPartTime })).toEqual({
      name: "Acme",
      timeZone: "UTC",
      defaultWorkSchedule: janPartTime,
    });
    expect(UpdateOrganization.safeParse({}).success).toBe(false);
    expect(UpdateOrganization.safeParse({ timeZone: null }).success).toBe(false);
    expect(UpdateOrganization.safeParse({ timeZone: "Mars/Olympus" }).success).toBe(false);
    expect(UpdateOrganization.safeParse({ defaultWorkSchedule: { "0": 480 } }).success).toBe(false);
    expect(UpdateOrganization.safeParse({ defaultWorkSchedule: [480] }).success).toBe(false);
  });

  it("definiuje pełny katalog zdarzeń Core (ADR-0105) bez danych osobowych", () => {
    expect(EVENTS_READ_SCOPE).toBe("core:events.read");
    expect(EVENTS_PUBLISH_SCOPE).toBe("core:events.publish");
    expect(AUDIT_WRITE_SCOPE).toBe("core:audit.write");
    expect(CORE_EVENT_CATALOG.definitions).toHaveLength(20);

    const occurredAt = new Date("2026-12-01T10:00:00.000Z");
    const samples = [
      organizationUpdated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "organization",
        resourceId: UUID_1,
        resourceVersion: 2,
        occurredAt,
        data: { changed: ["name", "timeZone"] },
      }),
      organizationCalendarUpdated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "organization",
        resourceId: UUID_1,
        resourceVersion: 3,
        occurredAt,
        data: { year: 2026 },
      }),
      organizationUnitCreated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "unit",
        resourceId: UUID_2,
        resourceVersion: 1,
        occurredAt,
        data: { name: "Magazyn", type: "TEAM", parentId: null, status: "ACTIVE" },
      }),
      organizationUnitUpdated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "unit",
        resourceId: UUID_2,
        resourceVersion: 2,
        occurredAt,
        data: { name: "Logistyka", type: "TEAM", parentId: UUID_3, status: "ACTIVE" },
      }),
      organizationUnitArchived.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "unit",
        resourceId: UUID_2,
        resourceVersion: 3,
        occurredAt,
        data: { name: "Logistyka", type: "TEAM", parentId: UUID_3, status: "ARCHIVED" },
      }),
      organizationUnitMemberAdded.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "unit",
        resourceId: UUID_2,
        resourceVersion: 4,
        occurredAt,
        data: { employeeId: UUID_3, role: "LEADER", previousRole: "MEMBER" },
      }),
      organizationUnitMemberRemoved.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "unit",
        resourceId: UUID_2,
        resourceVersion: 5,
        occurredAt,
        data: { employeeId: UUID_3, role: "LEADER" },
      }),
      organizationEmployeeCreated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "employee",
        resourceId: UUID_3,
        resourceVersion: 1,
        occurredAt,
        data: { status: "ACTIVE", changed: ["firstName", "lastName"] },
      }),
      organizationEmployeeUpdated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "employee",
        resourceId: UUID_3,
        resourceVersion: 2,
        occurredAt,
        data: { status: "ACTIVE", changed: ["jobTitle", "workSchedule"] },
      }),
      organizationEmployeeAnonymized.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "employee",
        resourceId: UUID_3,
        resourceVersion: 3,
        occurredAt,
        data: { requestId: "019430a0-0000-7000-8000-000000000001", accountId: null },
      }),
      organizationAccountInvited.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "account",
        resourceId: UUID_2,
        resourceVersion: 0,
        occurredAt,
        data: { employeeId: UUID_3, authzRevision: 0 },
      }),
      organizationAccountActivated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "account",
        resourceId: UUID_2,
        resourceVersion: 1,
        occurredAt,
        data: { employeeId: UUID_3, authzRevision: 1 },
      }),
      organizationAccountDeactivated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "account",
        resourceId: UUID_2,
        resourceVersion: 2,
        occurredAt,
        data: { employeeId: UUID_3, authzRevision: 2 },
      }),
      organizationAccountReactivated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "account",
        resourceId: UUID_2,
        resourceVersion: 3,
        occurredAt,
        data: { employeeId: UUID_3, authzRevision: 3 },
      }),
      organizationAppAccessGranted.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "account",
        resourceId: UUID_2,
        resourceVersion: 4,
        occurredAt,
        data: { productKey: "timotime", authzRevision: 4 },
      }),
      organizationAppAccessRevoked.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "account",
        resourceId: UUID_2,
        resourceVersion: 5,
        occurredAt,
        data: { productKey: "timotime", authzRevision: 5 },
      }),
      organizationDataDeletionRequested.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "data_request",
        resourceId: UUID_2,
        resourceVersion: 1,
        data: { requestId: UUID_2 },
      }),
      organizationDataExportRequested.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "data_export",
        resourceId: UUID_3,
        resourceVersion: 1,
        occurredAt,
        data: { exportId: UUID_3 },
      }),
      billingInvoiceCreated.create({
        source: "core",
        organizationId: UUID_1,
        resourceType: "invoice",
        resourceId: UUID_2,
        resourceVersion: 1,
        occurredAt,
        data: { kind: "INVOICE" },
      }),
    ];

    for (const sample of samples) {
      const parsed = CORE_EVENT_CATALOG.parse(sample);
      expect(parsed.status).toBe("known");
      if (parsed.status === "known") {
        expect(parsed.event.type).toBe(sample.type);
        expect(parsed.event.version).toBe(1);
      }
    }

    // Schematy data są ścisłe — nie przepuszczają danych osobowych ani obcych pól
    expect(billingInvoiceCreated.dataSchema.safeParse({ kind: "INVOICE", grossMinor: 123000 }).success).toBe(false);
    expect(
      organizationEmployeeUpdated.dataSchema.safeParse({
        status: "ACTIVE",
        changed: ["firstName"],
        firstName: "Anna",
      }).success,
    ).toBe(false);
    expect(organizationUpdated.dataSchema.safeParse({ changed: [] }).success).toBe(false);
    expect(organizationUpdated.dataSchema.safeParse({ changed: ["status"] }).success).toBe(false);
    expect(organizationCalendarUpdated.dataSchema.safeParse({ year: 2026, extra: true }).success).toBe(false);
    expect(organizationCalendarUpdated.dataSchema.safeParse({ year: 2026.5 }).success).toBe(false);
    expect(organizationEmployeeAnonymized.dataSchema.safeParse({ reason: "gdpr" }).success).toBe(false);
    expect(organizationDataExportRequested.dataSchema.safeParse({ exportId: UUID_1, extra: true }).success).toBe(false);
  });

  it("waliduje schematy eksportu danych firmy (ADR-0120)", () => {
    expect(CreateDataExportFile.parse({ attempt: 1, sizeBytes: 1 })).toEqual({ attempt: 1, sizeBytes: 1 });
    expect(CreateDataExportFile.parse({ attempt: 2, sizeBytes: DATA_EXPORT_MAX_FILE_BYTES }).sizeBytes).toBe(
      DATA_EXPORT_MAX_FILE_BYTES,
    );
    expect(CreateDataExportFile.safeParse({ attempt: 0, sizeBytes: 10 }).success).toBe(false);
    expect(CreateDataExportFile.safeParse({ attempt: 1, sizeBytes: 0 }).success).toBe(false);
    expect(CreateDataExportFile.safeParse({ attempt: 1, sizeBytes: DATA_EXPORT_MAX_FILE_BYTES + 1 }).success).toBe(
      false,
    );
    expect(
      DataExport.parse({
        id: UUID_1,
        status: "PREPARING",
        createdAt: "2026-12-23T10:00:00.000Z",
        readyAt: null,
        expiresAt: null,
        parts: [{ product: null, name: "Firma i pracownicy", completedAt: null, files: [] }],
      }).parts[0]?.product,
    ).toBeNull();
  });

  it("waliduje schematy publikacji zdarzeń produktów, źródła w kanale i wpisów audytu z produktów", () => {
    expect(MAX_PUBLISH_PRODUCT_EVENTS).toBe(50);
    expect(MAX_PRODUCT_EVENT_DATA_BYTES).toBe(16 * 1024);
    expect(MAX_PRODUCT_AUDIT_METADATA_BYTES).toBe(4 * 1024);

    expect(EventSource.parse("core")).toBe("core");
    expect(EventSource.parse("hirahr")).toBe("hirahr");
    expect(EventSource.parse("my-app")).toBe("my-app");
    expect(EventSource.safeParse("HiraHR").success).toBe(false);
    expect(EventSource.safeParse("a").success).toBe(false);

    expect(
      ProductEvent.parse({
        sequence: "42",
        id: UUID_1,
        type: "hirahr.absence.approved",
        version: 1,
        source: "hirahr",
        organizationId: UUID_2,
        resourceType: "absence",
        resourceId: UUID_3,
        resourceVersion: 1,
        occurredAt: "2026-12-01T10:00:00.000Z",
        data: { employeeId: UUID_3, from: "2026-12-02", to: "2026-12-04" },
      }).source,
    ).toBe("hirahr");

    const validEvent = {
      id: UUID_1,
      organizationId: UUID_2,
      type: "hirahr.absence.approved",
      version: 1,
      resourceType: "absence",
      resourceId: UUID_3,
      resourceVersion: 1,
      occurredAt: "2026-12-01T10:00:00.000Z",
      data: { employeeId: UUID_3, from: "2026-12-02", to: "2026-12-04" },
    };
    expect(PublishProductEventsRequest.parse({ events: [validEvent] }).events).toHaveLength(1);
    expect(PublishProductEventsRequest.safeParse({ events: [] }).success).toBe(false);
    expect(
      PublishProductEventsRequest.safeParse({
        events: Array.from({ length: MAX_PUBLISH_PRODUCT_EVENTS + 1 }, () => validEvent),
      }).success,
    ).toBe(false);
    expect(PublishProductEventsRequest.safeParse({ events: [{ ...validEvent, type: "hirahr" }] }).success).toBe(false);
    expect(PublishProductEventsRequest.safeParse({ events: [{ ...validEvent, version: 0 }] }).success).toBe(false);
    expect(PublishProductEventsRequest.safeParse({ events: [{ ...validEvent, version: 1001 }] }).success).toBe(false);
    expect(
      PublishProductEventsRequest.safeParse({ events: [{ ...validEvent, resourceType: "Bad-Type" }] }).success,
    ).toBe(false);
    expect(PublishProductEventsRequest.safeParse({ events: [{ ...validEvent, resourceVersion: -1 }] }).success).toBe(
      false,
    );
    expect(
      PublishProductEventsRequest.safeParse({
        events: [{ ...validEvent, data: { note: "ą".repeat(MAX_PRODUCT_EVENT_DATA_BYTES / 2) } }],
      }).success,
    ).toBe(false);
    expect(PublishProductEventsRequest.safeParse({ events: [{ ...validEvent, extra: true }] }).success).toBe(false);
    expect(PublishProductEventsResult.parse({ accepted: 2, duplicates: 1 })).toEqual({ accepted: 2, duplicates: 1 });

    expect(
      CreateProductAuditEntry.parse({
        action: "hirahr.documents.deleted",
        resourceType: "document",
        resourceId: UUID_3,
        actorAccountId: UUID_1,
        metadata: { part: "B" },
      }),
    ).toEqual({
      action: "hirahr.documents.deleted",
      resourceType: "document",
      resourceId: UUID_3,
      actorAccountId: UUID_1,
      metadata: { part: "B" },
    });
    expect(
      CreateProductAuditEntry.parse({
        action: "hirahr.documents.deleted",
        resourceType: "document",
        resourceId: UUID_3,
      }).metadata,
    ).toEqual({});
    expect(
      CreateProductAuditEntry.safeParse({
        action: "hirahr",
        resourceType: "document",
        resourceId: UUID_3,
      }).success,
    ).toBe(false);
    expect(
      CreateProductAuditEntry.safeParse({
        action: `hirahr.${"a".repeat(95)}`,
        resourceType: "document",
        resourceId: UUID_3,
      }).success,
    ).toBe(false);
    expect(
      CreateProductAuditEntry.safeParse({
        action: "hirahr.documents.deleted",
        resourceType: "document",
        resourceId: UUID_3,
        metadata: { payload: "ż".repeat(MAX_PRODUCT_AUDIT_METADATA_BYTES / 2) },
      }).success,
    ).toBe(false);

    expect(ProductAuditLogResult.parse({ id: UUID_1, createdAt: "2026-12-01T10:00:00.000Z" }).id).toBe(UUID_1);
  });

  it("waliduje schematy ról produktowych na zasobie (ADR-0109) i kod APP_ACCESS_REQUIRED", () => {
    expect(RESOURCE_ROLES_WRITE_SCOPE).toBe("core:resource_roles.write");
    expect(ERROR_CODES).toContain("APP_ACCESS_REQUIRED");

    expect(ResourceRoleId.parse("project:01a2_b-c.1")).toBe("project:01a2_b-c.1");
    expect(ResourceRoleId.parse(`a:${"x".repeat(159)}`)).toHaveLength(161);
    expect(ResourceRoleId.safeParse("project").success).toBe(false);
    expect(ResourceRoleId.safeParse("Project:123").success).toBe(false);
    expect(ResourceRoleId.safeParse("project:123/456").success).toBe(false);
    expect(ResourceRoleId.safeParse(`${"a".repeat(40)}:${"x".repeat(160)}`).success).toBe(false);

    expect(
      CreateProductResourceRole.parse({
        accountId: UUID_1,
        roleKey: "kivotasks.guest",
        resourceId: "project:01a2",
        actorAccountId: UUID_2,
      }),
    ).toEqual({
      accountId: UUID_1,
      roleKey: "kivotasks.guest",
      resourceId: "project:01a2",
      actorAccountId: UUID_2,
    });
    expect(
      CreateProductResourceRole.parse({
        accountId: UUID_1,
        roleKey: "kivotasks.guest",
        resourceId: "project:01a2",
        validUntil: "2027-01-01T00:00:00.000Z",
        actorAccountId: UUID_2,
      }).validUntil,
    ).toBe("2027-01-01T00:00:00.000Z");
    expect(
      CreateProductResourceRole.safeParse({
        accountId: UUID_1,
        roleKey: "kivotasks.guest",
        resourceId: "project:01a2",
        actorAccountId: UUID_2,
        extra: true,
      }).success,
    ).toBe(false);

    expect(ListProductResourceRolesQuery.parse({ resourceId: "project:1" })).toEqual({ resourceId: "project:1" });
    expect(DeleteProductResourceRoleQuery.parse({ actorAccountId: UUID_2 })).toEqual({ actorAccountId: UUID_2 });
    expect(DeleteProductResourceRolesQuery.parse({ resourceId: "project:1", actorAccountId: UUID_2 })).toEqual({
      resourceId: "project:1",
      actorAccountId: UUID_2,
    });
    expect(
      ProductResourceRole.parse({
        id: UUID_3,
        accountId: UUID_1,
        roleKey: "kivotasks.guest",
        resourceId: "project:01a2",
        validUntil: null,
        grantedByAccountId: UUID_2,
        createdAt: "2026-12-01T10:00:00.000Z",
      }).roleKey,
    ).toBe("kivotasks.guest");
  });
});
