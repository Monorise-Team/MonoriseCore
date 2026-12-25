/**
 * Katalog zdarzeń Core (ADR-0105, MonoriseCore#113).
 *
 * Zasada minimum danych: zdarzenia niosą wyłącznie identyfikatory, stany, nazwy zmienionych pól
 * i strukturę firmy (nazwa/typ jednostki). Nigdy nie zawierają imion, nazwisk, adresów e-mail ani
 * innych danych osobowych — produkty pobierają szczegóły z katalogu Core (`directory/*`).
 */
import { defineEvent, defineEventCatalog, organizationPermissionsChanged } from "@monorise-team/events";
import { productNameSchema } from "@monorise-team/permissions";
import { z } from "zod";
import { CalendarYear } from "./calendar.js";
import { InvoiceKind } from "./invoices.js";

export const ORGANIZATION_UPDATED_FIELDS = ["name", "timeZone", "defaultWorkSchedule"] as const;
export const OrganizationUpdatedField = z.enum(ORGANIZATION_UPDATED_FIELDS);
export type OrganizationUpdatedField = z.infer<typeof OrganizationUpdatedField>;

const EventUnitType = z.enum(["BRANCH", "DEPARTMENT", "TEAM"]);
const EventUnitStatus = z.enum(["ACTIVE", "ARCHIVED"]);
const EventUnitMembershipRole = z.enum(["MEMBER", "LEADER"]);
const EventEmployeeStatus = z.enum(["ACTIVE", "FORMER", "ANONYMIZED"]);

export const OrganizationUpdatedData = z
  .object({
    changed: z.array(OrganizationUpdatedField).min(1),
  })
  .strict();
export type OrganizationUpdatedData = z.infer<typeof OrganizationUpdatedData>;

export const OrganizationCalendarUpdatedData = z
  .object({
    year: CalendarYear,
  })
  .strict();
export type OrganizationCalendarUpdatedData = z.infer<typeof OrganizationCalendarUpdatedData>;

export const UnitEventData = z
  .object({
    name: z.string().min(1),
    type: EventUnitType,
    parentId: z.uuid().nullable(),
    status: EventUnitStatus,
  })
  .strict();
export type UnitEventData = z.infer<typeof UnitEventData>;

export const UnitMemberEventData = z
  .object({
    employeeId: z.uuid(),
    role: EventUnitMembershipRole,
  })
  .strict();
export type UnitMemberEventData = z.infer<typeof UnitMemberEventData>;

/**
 * Dane `organization.unit.member.added`. Zdarzenie przychodzi przy nowej osobie w dziale (`previousRole: null`)
 * i przy zmianie jej roli (poprzednia rola), a produkty muszą je odróżnić (ADR-0123).
 */
export const UnitMemberAddedEventData = UnitMemberEventData.extend({
  previousRole: EventUnitMembershipRole.nullable(),
}).strict();
export type UnitMemberAddedEventData = z.infer<typeof UnitMemberAddedEventData>;

export const EmployeeCreatedEventData = z
  .object({
    status: EventEmployeeStatus,
    changed: z.array(z.string().min(1)),
  })
  .strict();
export type EmployeeCreatedEventData = z.infer<typeof EmployeeCreatedEventData>;

export const EmployeeUpdatedEventData = z
  .object({
    status: EventEmployeeStatus,
    changed: z.array(z.string().min(1)).min(1),
  })
  .strict();
export type EmployeeUpdatedEventData = z.infer<typeof EmployeeUpdatedEventData>;

/**
 * `requestId` to zlecenie, które produkt potwierdza po usunięciu danych osoby u siebie (ADR-0120). `accountId` to jej
 * dawne konto (`null`, gdy go nie miała): po końcu dostępu produkt nie zapyta już o nie katalogu.
 */
export const EmployeeAnonymizedEventData = z.object({ requestId: z.uuid(), accountId: z.uuid().nullable() }).strict();
export type EmployeeAnonymizedEventData = z.infer<typeof EmployeeAnonymizedEventData>;

export const DataExportRequestedEventData = z.object({ exportId: z.uuid() }).strict();
export type DataExportRequestedEventData = z.infer<typeof DataExportRequestedEventData>;

export const DataDeletionRequestedEventData = z.object({ requestId: z.uuid() }).strict();
export type DataDeletionRequestedEventData = z.infer<typeof DataDeletionRequestedEventData>;

export const AccountEventData = z
  .object({
    employeeId: z.uuid(),
    authzRevision: z.number().int().nonnegative(),
  })
  .strict();
export type AccountEventData = z.infer<typeof AccountEventData>;

export const AppAccessEventData = z
  .object({
    productKey: productNameSchema,
    authzRevision: z.number().int().nonnegative(),
  })
  .strict();
export type AppAccessEventData = z.infer<typeof AppAccessEventData>;

// ── Definicje zdarzeń Core (wersja 1) ───────────────────────────────────────────────────────────

export const organizationUpdated = defineEvent({
  type: "organization.updated",
  version: 1,
  data: OrganizationUpdatedData,
});

export const organizationCalendarUpdated = defineEvent({
  type: "organization.calendar.updated",
  version: 1,
  data: OrganizationCalendarUpdatedData,
});

export const organizationUnitCreated = defineEvent({
  type: "organization.unit.created",
  version: 1,
  data: UnitEventData,
});

export const organizationUnitUpdated = defineEvent({
  type: "organization.unit.updated",
  version: 1,
  data: UnitEventData,
});

export const organizationUnitArchived = defineEvent({
  type: "organization.unit.archived",
  version: 1,
  data: UnitEventData,
});

export const organizationUnitMemberAdded = defineEvent({
  type: "organization.unit.member.added",
  version: 1,
  data: UnitMemberAddedEventData,
});

export const organizationUnitMemberRemoved = defineEvent({
  type: "organization.unit.member.removed",
  version: 1,
  data: UnitMemberEventData,
});

export const organizationEmployeeCreated = defineEvent({
  type: "organization.employee.created",
  version: 1,
  data: EmployeeCreatedEventData,
});

export const organizationEmployeeUpdated = defineEvent({
  type: "organization.employee.updated",
  version: 1,
  data: EmployeeUpdatedEventData,
});

export const organizationEmployeeAnonymized = defineEvent({
  type: "organization.employee.anonymized",
  version: 1,
  data: EmployeeAnonymizedEventData,
});

export const organizationDataExportRequested = defineEvent({
  type: "organization.data_export.requested",
  version: 1,
  data: DataExportRequestedEventData,
});

/** Umowa firmy się skończyła i minął czas na pobranie danych: produkt usuwa wszystko, co ma o tej firmie (ADR-0120). */
export const organizationDataDeletionRequested = defineEvent({
  type: "organization.data_deletion.requested",
  version: 1,
  data: DataDeletionRequestedEventData,
});

export const organizationAccountInvited = defineEvent({
  type: "organization.account.invited",
  version: 1,
  data: AccountEventData,
});

export const organizationAccountActivated = defineEvent({
  type: "organization.account.activated",
  version: 1,
  data: AccountEventData,
});

export const organizationAccountDeactivated = defineEvent({
  type: "organization.account.deactivated",
  version: 1,
  data: AccountEventData,
});

export const organizationAccountReactivated = defineEvent({
  type: "organization.account.reactivated",
  version: 1,
  data: AccountEventData,
});

export const organizationAppAccessGranted = defineEvent({
  type: "organization.app_access.granted",
  version: 1,
  data: AppAccessEventData,
});

export const organizationAppAccessRevoked = defineEvent({
  type: "organization.app_access.revoked",
  version: 1,
  data: AppAccessEventData,
});

export const BillingInvoiceEventData = z.object({ kind: InvoiceKind }).strict();
export type BillingInvoiceEventData = z.infer<typeof BillingInvoiceEventData>;

/** Nowa faktura za Monorise; kwoty i numery produkt pobiera z Core (ADR-0127), bo kanał czytają wszystkie aplikacje. */
export const billingInvoiceCreated = defineEvent({
  type: "billing.invoice.created",
  version: 1,
  data: BillingInvoiceEventData,
});

export { organizationPermissionsChanged };

/** Pełny katalog zdarzeń publikowanych przez Core (ADR-0100 + ADR-0105). */
export const CORE_EVENT_CATALOG = defineEventCatalog([
  organizationUpdated,
  organizationCalendarUpdated,
  organizationUnitCreated,
  organizationUnitUpdated,
  organizationUnitArchived,
  organizationUnitMemberAdded,
  organizationUnitMemberRemoved,
  organizationEmployeeCreated,
  organizationEmployeeUpdated,
  organizationEmployeeAnonymized,
  organizationDataExportRequested,
  organizationDataDeletionRequested,
  organizationAccountInvited,
  organizationAccountActivated,
  organizationAccountDeactivated,
  organizationAccountReactivated,
  organizationAppAccessGranted,
  organizationAppAccessRevoked,
  organizationPermissionsChanged,
  billingInvoiceCreated,
] as const);
