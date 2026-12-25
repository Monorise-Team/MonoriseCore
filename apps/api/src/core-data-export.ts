/**
 * Część samego Core w eksporcie danych firmy (ADR-0120, MonoriseCore#214): „Firma i pracownicy”.
 * Nową tabelę w bazie dopisz do eksportu albo do `NOT_EXPORTED_MODELS` z powodem; pilnuje tego test.
 */
import { INVOICE_FILES, NOTIFICATION_CATEGORIES, WorkSchedule } from "@core/contracts";
import {
  withOrganization,
  type AccountStatus,
  type AppAccessStatus,
  type AuditActorType,
  type DataExportStatus,
  type DataRequestStatus,
  type DataRetentionReason,
  type DomainStatus,
  type EmployeeStatus,
  type EntitlementSourceType,
  type EntitlementStatus,
  type InvitationStatus,
  type InvoiceKind,
  type OrganizationStatus,
  type Prisma,
  type PrismaClient,
  type ScopeType,
  type SupportAccessKind,
  type SupportAccessStatus,
  type Tx,
  type UnitMembershipRole,
  type UnitStatus,
  type UnitType,
} from "@core/db";
import type { DataExportJob, ExportColumn, ExportWriter } from "@monorise-team/sdk/exports";
import { getAuditActionLabel, sanitizeAuditMetadata } from "./audit.js";
import type { ExportStorage } from "./export-storage.js";
import { correctedInvoices, readInvoiceFile, storedInvoiceFileName } from "./invoices.js";
import { DEFAULT_STORAGE_LIMIT_BYTES } from "./usage.js";

export const EXPORTED_MODELS = [
  "Account",
  "AppAccess",
  "AuditLog",
  "BillingProfile",
  "DataExport",
  "DataRequest",
  "DataRequestPart",
  "Employee",
  "Entitlement",
  "Invitation",
  "Invoice",
  "NotificationPreference",
  "Organization",
  "OrganizationDayOff",
  "OrganizationDomain",
  "OrganizationLimit",
  "OrganizationUnit",
  "Permission",
  "Role",
  "RoleAssignment",
  "RolePermission",
  "SupportAccessEntry",
  "SupportAccessGrant",
  "SupportAccessGrantProduct",
  "UnitMembership",
  "UsageRecord",
] as const;

/** Tabele, których celowo nie ma w eksporcie, z powodem. */
export const NOT_EXPORTED_MODELS: Readonly<Record<string, string>> = {
  AuthCredential: "skróty haseł",
  AuthJwks: "klucze podpisujące tokeny",
  AuthOAuthAccessToken: "tokeny",
  AuthOAuthClient: "dane platformy i sekrety aplikacji",
  AuthOAuthClientAssertion: "tokeny",
  AuthOAuthClientResource: "dane platformy",
  AuthOAuthConsent: "stan techniczny logowania",
  AuthOAuthRefreshToken: "tokeny",
  AuthOAuthResource: "dane platformy",
  AuthPasskey: "klucze dostępu osób",
  AuthPasswordAttempt: "liczniki błędnych haseł i kodów QR bez danych osób, wygasają najpóźniej po godzinie",
  AuthQrSignIn: "oczekujące logowania telefonu kodem QR, znikają po użyciu albo po kilku minutach",
  AuthSession: "sesje",
  AuthTwoFactor: "sekrety drugiego kroku logowania i kody zapasowe",
  AuthUser: "konto logowania; eksport podaje tylko, czy ma włączony drugi krok",
  AuthVerification: "jednorazowe kody",
  DataExportFile: "adresy plików w magazynie, znikają po 7 dniach",
  DataExportPart: "stan techniczny przygotowania eksportu",
  EmergencyAccessRequest:
    "prośby zespołu Monorise o dostęp awaryjny; udzielony dostęp jest w „dostep-serwisowy”, a decyzje w dzienniku",
  EmergencyAccessRequestProduct: "aplikacje z prośby o dostęp awaryjny; udzielone są w „dostep-serwisowy”",
  IdempotencyKey: "stan techniczny API",
  LimitAlert: "stan techniczny ostrzeżeń",
  MailOutbox: "kolejka techniczna poczty",
  Notification: "kopie wysłanych powiadomień, źródłem są aplikacje",
  OrganizationDeletion: "wpis platformy po usuniętej firmie, powstaje dopiero po usunięciu danych",
  OutboxEvent: "kolejka techniczna zdarzeń",
  Product: "dane platformy; nazwy aplikacji są w tabelach",
  PushDevice: "identyfikatory telefonów do powiadomień, znikają po wylogowaniu",
  PushOutbox: "kolejka techniczna powiadomień na telefon",
};

const ORGANIZATION_STATUS: Record<OrganizationStatus, string> = {
  PENDING_VERIFICATION: "Czeka na potwierdzenie domeny",
  ACTIVE: "Aktywna",
  SUSPENDED: "Zawieszona",
  OFFBOARDING: "Kończy umowę",
  DELETED: "Usunięta",
};
const DOMAIN_STATUS: Record<DomainStatus, string> = {
  PENDING: "Czeka na potwierdzenie",
  VERIFIED: "Potwierdzona",
  FAILED: "Niepotwierdzona",
  REVOKED: "Wycofana",
};
const EMPLOYEE_STATUS: Record<EmployeeStatus, string> = {
  ACTIVE: "Zatrudnienie trwa",
  FORMER: "Zatrudnienie zakończone",
  ANONYMIZED: "Dane usunięte",
};
const ACCOUNT_STATUS: Record<AccountStatus, string> = {
  INVITED: "Zaproszone",
  ACTIVE: "Aktywne",
  DEACTIVATED: "Wyłączone",
};
const INVITATION_STATUS: Record<InvitationStatus, string> = {
  PENDING: "Czeka",
  ACCEPTED: "Przyjęte",
  EXPIRED: "Wygasło",
  REVOKED: "Wycofane",
};
const UNIT_TYPE: Record<UnitType, string> = { BRANCH: "Oddział", DEPARTMENT: "Dział", TEAM: "Zespół" };
const UNIT_STATUS: Record<UnitStatus, string> = { ACTIVE: "Aktywna", ARCHIVED: "W archiwum" };
const UNIT_ROLE: Record<UnitMembershipRole, string> = { MEMBER: "Członek", LEADER: "Kierownik" };
const SCOPE_TYPE: Record<ScopeType, string> = {
  ORGANIZATION: "Cała firma",
  UNIT: "Jednostka",
  RESOURCE: "Wybrany element",
};
const ENTITLEMENT_STATUS: Record<EntitlementStatus, string> = {
  ACTIVE: "Aktywny",
  SUSPENDED: "Zawieszony",
  ENDED: "Zakończony",
};
const ENTITLEMENT_SOURCE: Record<EntitlementSourceType, string> = {
  CONTRACT: "Umowa",
  SUBSCRIPTION: "Subskrypcja",
  TRIAL: "Okres próbny",
  MANUAL: "Zespół Monorise",
  OFFER: "Oferta",
  PACKAGE: "Pakiet",
};
const INVOICE_KIND: Record<InvoiceKind, string> = { INVOICE: "Faktura", CORRECTION: "Korekta" };
const APP_ACCESS_STATUS: Record<AppAccessStatus, string> = { ACTIVE: "Włączony", REVOKED: "Wyłączony" };
const DATA_REQUEST_STATUS: Record<DataRequestStatus, string> = { PENDING: "W toku", COMPLETED: "Zakończone" };
const RETENTION_REASON: Record<DataRetentionReason, string> = {
  EMPLOYEE_FILES: "Akta pracownicze",
  WORKING_TIME_RECORDS: "Ewidencja czasu pracy",
  ACCOUNTING_DOCUMENTS: "Dokumenty księgowe",
};
const DATA_EXPORT_STATUS: Record<DataExportStatus, string> = {
  PREPARING: "Przygotowywany",
  PARTIAL: "Niepełny",
  READY: "Gotowy",
  EXPIRED: "Wygasł",
};
const SUPPORT_ACCESS_KIND: Record<SupportAccessKind, string> = { CONSENT: "Zgoda Ownera", EMERGENCY: "Awaryjny" };
const SUPPORT_ACCESS_STATUS: Record<SupportAccessStatus, string> = {
  ACTIVE: "Udzielony",
  REVOKED: "Odwołany",
  EXPIRED: "Wygasł",
};
const ACTOR_TYPE: Record<AuditActorType, string> = {
  ACCOUNT: "Osoba",
  OPERATOR: "Wsparcie Monorise",
  SYSTEM: "System",
  PRODUCT: "Aplikacja",
};
const CATEGORY_NAMES = new Map<string, string>(NOTIFICATION_CATEGORIES.map(({ key, name }) => [key, name]));

const WEEKDAYS = [
  ["1", "pon."],
  ["2", "wt."],
  ["3", "śr."],
  ["4", "czw."],
  ["5", "pt."],
  ["6", "sob."],
  ["7", "niedz."],
] as const;

/** Wymiar pracy jako tekst, np. „pon. 8 h, wt. 7 h 30 min”; `null`, gdy nie jest ustawiony. */
export function workScheduleText(value: Prisma.JsonValue | null): string | null {
  const schedule = WorkSchedule.safeParse(value).data;
  if (!schedule) return null;
  const days = WEEKDAYS.flatMap(([day, name]) => {
    const total = schedule[day] ?? 0;
    if (total === 0) return [];
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    return [[name, hours > 0 && `${hours} h`, minutes > 0 && `${minutes} min`].filter(Boolean).join(" ")];
  });
  return days.length > 0 ? days.join(", ") : "brak dni pracy";
}

export interface CollectCoreDataOptions {
  /** Magazyn z plikami faktur. */
  readonly storage: Pick<ExportStorage, "get">;
  /** Limit miejsca na pliki firmy bez własnego limitu. */
  readonly storageLimitBytes?: number;
  readonly pageSize?: number;
}

type Column<T> = readonly [key: string, label: string, value: ExportColumn<T>["value"]];

const day = (date: Date | null) => date && date.toISOString().slice(0, 10);

/** Zapisuje do archiwum wszystkie dane firmy, które ma Core. Tylko odczyt, zawsze w kontekście tej jednej firmy. */
export async function collectCoreData(
  db: PrismaClient,
  writer: ExportWriter,
  job: DataExportJob,
  signal: AbortSignal,
  options: CollectCoreDataOptions,
): Promise<void> {
  const { organizationId } = job;
  const pageSize = options.pageSize ?? 500;

  const read = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    return withOrganization(db, organizationId, async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return fn(tx);
    });
  };

  /** Wiersze stronami, każda w krótkiej transakcji, żeby duża firma nie zajęła pamięci ani połączenia z bazą. */
  async function* pages<T>(readPage: (tx: Tx, after: T | undefined) => Promise<T[]>): AsyncGenerator<T> {
    let after: T | undefined;
    do {
      const page = await read((tx) => readPage(tx, after));
      yield* page;
      after = page.length === pageSize ? page.at(-1) : undefined;
    } while (after);
  }

  /** Strona tabeli z kluczem `id`. */
  const byId = (after: { readonly id: string } | undefined) => ({
    where: { organizationId, ...(after && { id: { gt: after.id } }) },
    orderBy: { id: "asc" as const },
    take: pageSize,
  });

  const table = <T>(
    name: string,
    description: string,
    rows: Iterable<T> | AsyncIterable<T>,
    columns: readonly Column<T>[],
  ) =>
    writer.addTable<T>({
      name,
      description,
      rows,
      columns: columns.map(([key, label, value]) => ({ key, label, value })),
    });

  const personNames = new Map<string, string>();
  const accountNames = new Map<string, string>();
  for await (const { id, firstName, lastName, account } of pages((tx, after: { id: string } | undefined) =>
    tx.employee.findMany({
      ...byId(after),
      select: { id: true, firstName: true, lastName: true, account: { select: { id: true } } },
    }),
  ) as AsyncGenerator<{ id: string; firstName: string; lastName: string; account: { id: string } | null }>) {
    const name = `${firstName} ${lastName}`.trim();
    personNames.set(id, name);
    if (account) accountNames.set(account.id, name);
  }
  const person = (employeeId: string | null) => employeeId && personNames.get(employeeId);
  const account = (accountId: string | null) => accountId && accountNames.get(accountId);

  const { organization, billingProfile, customLimits, unitNames, productNames } = await read(async (tx) => ({
    billingProfile: await tx.billingProfile.findUnique({ where: { organizationId } }),
    organization: await tx.organization.findUniqueOrThrow({ where: { id: organizationId } }),
    customLimits: await tx.organizationLimit.findMany({ where: { organizationId } }),
    unitNames: new Map(
      (await tx.organizationUnit.findMany({ where: { organizationId }, select: { id: true, name: true } })).map(
        ({ id, name }) => [id, name],
      ),
    ),
    productNames: new Map(
      (await tx.product.findMany({ select: { id: true, name: true } })).map(({ id, name }) => [id, name]),
    ),
  }));
  const product = (productId: string | null) => (productId === null ? "Monorise" : productNames.get(productId));

  await table(
    "firma",
    "Podstawowe dane i ustawienia firmy",
    [organization],
    [
      ["id", "Identyfikator", (row) => row.id],
      ["name", "Nazwa", (row) => row.name],
      ["status", "Stan", (row) => ORGANIZATION_STATUS[row.status]],
      ["owner", "Owner", (row) => account(row.ownerAccountId)],
      ["ownerAccountId", "Identyfikator konta Ownera", (row) => row.ownerAccountId],
      ["timeZone", "Strefa czasowa", (row) => row.timeZone],
      ["defaultWorkSchedule", "Domyślny wymiar pracy", (row) => workScheduleText(row.defaultWorkSchedule)],
      ["mfaRequiredForAll", "Drugi krok logowania wymagany od wszystkich", (row) => row.mfaRequiredForAll],
      ["createdAt", "Data założenia", (row) => row.createdAt],
      ["suspendedAt", "Data zawieszenia", (row) => row.suspendedAt],
      ["offboardingStartedAt", "Początek zakończenia umowy", (row) => row.offboardingStartedAt],
      ["deletionScheduledAt", "Termin usunięcia danych firmy", (row) => row.deletionScheduledAt],
    ],
  );

  await table("dane-do-faktury", "Dane do faktur za Monorise", billingProfile ? [billingProfile] : [], [
    ["legalName", "Pełna nazwa", (row) => row.legalName],
    ["taxId", "NIP albo numer VAT UE", (row) => row.taxId],
    ["addressLine1", "Ulica i numer", (row) => row.addressLine1],
    ["addressLine2", "Druga linia adresu", (row) => row.addressLine2],
    ["postalCode", "Kod pocztowy", (row) => row.postalCode],
    ["city", "Miejscowość", (row) => row.city],
    ["countryCode", "Kraj", (row) => row.countryCode],
    ["invoiceEmail", "E-mail do faktur", (row) => row.invoiceEmail],
    ["updatedAt", "Data ostatniej zmiany", (row) => row.updatedAt],
  ]);

  const invoices = () => pages<Prisma.InvoiceModel>((tx, after) => tx.invoice.findMany(byId(after)));
  await table("faktury", "Faktury za Monorise; kwoty w korektach są różnicą", invoices(), [
    ["id", "Identyfikator", (row) => row.id],
    ["number", "Numer", (row) => row.number],
    ["ksefNumber", "Numer KSeF", (row) => row.ksefNumber],
    ["kind", "Rodzaj", (row) => INVOICE_KIND[row.kind]],
    [
      "corrects",
      "Poprawiane faktury",
      (row) =>
        correctedInvoices(row)
          .map(({ number }) => number)
          .join(", "),
    ],
    ["correctionReason", "Przyczyna korekty", (row) => row.correctionReason],
    ["issueDate", "Data wystawienia", (row) => day(row.issueDate)],
    ["periodFrom", "Okres od", (row) => day(row.periodFrom)],
    ["periodTo", "Okres do", (row) => day(row.periodTo)],
    ["currency", "Waluta", (row) => row.currency],
    ["net", "Netto", (row) => Number(row.netMinor) / 100],
    ["vat", "VAT", (row) => Number(row.vatMinor) / 100],
    ["gross", "Brutto", (row) => Number(row.grossMinor) / 100],
    ["dueDate", "Termin płatności", (row) => day(row.dueDate)],
    ["paidDate", "Data wpłaty", (row) => day(row.paidDate)],
    ["seller", "Sprzedawca", (row) => row.sellerName],
    ["buyer", "Nabywca", (row) => row.buyerName],
    ["buyerTaxId", "NIP albo numer VAT UE nabywcy", (row) => row.buyerTaxId],
    ["createdAt", "Data dodania", (row) => row.createdAt],
  ]);
  writer.describeFolder("faktury", "Pliki faktur za Monorise: PDF, XML i UPO, w folderach z numerem KSeF");
  for await (const invoice of invoices()) {
    for (const file of INVOICE_FILES) {
      signal.throwIfAborted();
      await writer.addFile({
        path: `faktury/${invoice.ksefNumber}/${storedInvoiceFileName(file)}`,
        data: await readInvoiceFile(options.storage, invoice, file),
      });
    }
  }

  await table(
    "domeny",
    "Domeny e-mail firmy",
    pages<Prisma.OrganizationDomainModel>((tx, after) => tx.organizationDomain.findMany(byId(after))),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["domain", "Domena", (row) => row.domain],
      ["status", "Stan", (row) => DOMAIN_STATUS[row.status]],
      ["isPrimary", "Domena główna", (row) => row.isPrimary],
      ["verifiedAt", "Data potwierdzenia", (row) => row.verifiedAt],
      ["createdAt", "Data dodania", (row) => row.createdAt],
    ],
  );

  await table(
    "dni-wolne-firmy",
    "Dni wolne wyznaczone przez firmę",
    pages<Prisma.OrganizationDayOffModel>((tx, after) => tx.organizationDayOff.findMany(byId(after))),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["date", "Dzień", (row) => day(row.date)],
      ["name", "Nazwa", (row) => row.name],
      ["createdBy", "Kto dodał", (row) => account(row.createdByAccountId)],
      ["createdAt", "Data dodania", (row) => row.createdAt],
    ],
  );

  await table(
    "jednostki",
    "Struktura firmy: oddziały, działy i zespoły",
    pages<Prisma.OrganizationUnitModel>((tx, after) => tx.organizationUnit.findMany(byId(after))),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["name", "Nazwa", (row) => row.name],
      ["type", "Rodzaj", (row) => UNIT_TYPE[row.type]],
      ["status", "Stan", (row) => UNIT_STATUS[row.status]],
      ["parent", "Jednostka nadrzędna", (row) => row.parentId && unitNames.get(row.parentId)],
      ["parentId", "Identyfikator jednostki nadrzędnej", (row) => row.parentId],
      ["createdAt", "Data dodania", (row) => row.createdAt],
    ],
  );

  await table(
    "osoby-w-jednostkach",
    "Kto należy do której jednostki",
    pages<Prisma.UnitMembershipModel>((tx, after) => tx.unitMembership.findMany(byId(after))),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["employee", "Osoba", (row) => person(row.employeeId)],
      ["employeeId", "Identyfikator osoby", (row) => row.employeeId],
      ["unit", "Jednostka", (row) => unitNames.get(row.unitId)],
      ["unitId", "Identyfikator jednostki", (row) => row.unitId],
      ["role", "Rola w jednostce", (row) => UNIT_ROLE[row.role]],
      ["joinedAt", "Od kiedy", (row) => row.joinedAt],
    ],
  );

  await table(
    "pracownicy",
    "Osoby zatrudnione teraz i dawniej",
    pages<Prisma.EmployeeGetPayload<{ include: { account: { select: { id: true } } } }>>((tx, after) =>
      tx.employee.findMany({ ...byId(after), include: { account: { select: { id: true } } } }),
    ),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["firstName", "Imię", (row) => row.firstName],
      ["lastName", "Nazwisko", (row) => row.lastName],
      ["workEmail", "E-mail służbowy", (row) => row.workEmail],
      ["jobTitle", "Stanowisko", (row) => row.jobTitle],
      ["status", "Stan", (row) => EMPLOYEE_STATUS[row.status]],
      ["workSchedule", "Własny wymiar pracy", (row) => workScheduleText(row.workSchedule)],
      ["accountId", "Identyfikator konta", (row) => row.account?.id],
      ["createdAt", "Data dodania", (row) => row.createdAt],
    ],
  );

  await table(
    "konta",
    "Konta do logowania, bez haseł i kodów",
    pages<Prisma.AccountGetPayload<{ include: { authUser: { select: { twoFactorEnabled: true } } } }>>((tx, after) =>
      tx.account.findMany({ ...byId(after), include: { authUser: { select: { twoFactorEnabled: true } } } }),
    ),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["employee", "Osoba", (row) => person(row.employeeId)],
      ["employeeId", "Identyfikator osoby", (row) => row.employeeId],
      ["email", "E-mail", (row) => row.email],
      ["status", "Stan", (row) => ACCOUNT_STATUS[row.status]],
      ["twoFactorEnabled", "Drugi krok logowania włączony", (row) => row.authUser.twoFactorEnabled],
      ["lastLoginAt", "Ostatnie logowanie", (row) => row.lastLoginAt],
      ["createdAt", "Data dodania", (row) => row.createdAt],
      ["deactivatedAt", "Data wyłączenia", (row) => row.deactivatedAt],
    ],
  );

  await table(
    "zaproszenia",
    "Zaproszenia do firmy",
    pages<Omit<Prisma.InvitationModel, "tokenHash">>((tx, after) =>
      tx.invitation.findMany({ ...byId(after), omit: { tokenHash: true } }),
    ),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["employee", "Osoba", (row) => account(row.accountId)],
      ["accountId", "Identyfikator konta", (row) => row.accountId],
      ["email", "E-mail", (row) => row.email],
      ["status", "Stan", (row) => INVITATION_STATUS[row.status]],
      ["invitedBy", "Kto zaprosił", (row) => account(row.invitedByAccountId)],
      ["createdAt", "Data wysłania", (row) => row.createdAt],
      ["expiresAt", "Ważne do", (row) => row.expiresAt],
      ["acceptedAt", "Data przyjęcia", (row) => row.acceptedAt],
    ],
  );

  // Gotowe role są wspólne dla wszystkich firm, więc w eksporcie są tylko te, które ktoś w tej firmie ma
  const roleWhere = (after: { readonly id: string } | undefined): Prisma.RoleWhereInput => ({
    ...(after && { id: { gt: after.id } }),
    OR: [{ organizationId }, { organizationId: null, assignments: { some: { organizationId } } }],
  });
  await table(
    "role",
    "Role firmy i gotowe role, z których firma korzysta",
    pages<Prisma.RoleModel>((tx, after) =>
      tx.role.findMany({ where: roleWhere(after), orderBy: { id: "asc" }, take: pageSize }),
    ),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["name", "Nazwa", (row) => row.name],
      ["description", "Opis", (row) => row.description],
      ["application", "Aplikacja", (row) => product(row.productId)],
      ["origin", "Pochodzenie", (row) => (row.organizationId ? "Rola firmy" : "Gotowa rola")],
      ["archivedAt", "Data archiwizacji", (row) => row.archivedAt],
      ["createdAt", "Data dodania", (row) => row.createdAt],
    ],
  );

  const rolePermissions = async function* () {
    const include = {
      permissions: { include: { permission: true }, orderBy: { permission: { key: "asc" } } },
    } satisfies Prisma.RoleInclude;
    const roles = pages<Prisma.RoleGetPayload<{ include: typeof include }>>((tx, after) =>
      tx.role.findMany({ where: roleWhere(after), orderBy: { id: "asc" }, take: pageSize, include }),
    );
    for await (const role of roles) yield* role.permissions.map(({ permission }) => ({ role, permission }));
  };
  await table("uprawnienia-rol", "Uprawnienia w każdej roli", rolePermissions(), [
    ["role", "Rola", ({ role }) => role.name],
    ["roleId", "Identyfikator roli", ({ role }) => role.id],
    ["permission", "Uprawnienie", ({ permission }) => permission.key],
    ["description", "Opis", ({ permission }) => permission.description],
  ]);

  await table(
    "przypisania-rol",
    "Kto ma jaką rolę i w jakim zakresie",
    pages<Prisma.RoleAssignmentGetPayload<{ include: { role: { select: { name: true } } } }>>((tx, after) =>
      tx.roleAssignment.findMany({ ...byId(after), include: { role: { select: { name: true } } } }),
    ),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["employee", "Osoba", (row) => account(row.accountId)],
      ["accountId", "Identyfikator konta", (row) => row.accountId],
      ["role", "Rola", (row) => row.role.name],
      ["roleId", "Identyfikator roli", (row) => row.roleId],
      ["scopeType", "Zakres", (row) => SCOPE_TYPE[row.scopeType]],
      ["unit", "Jednostka", (row) => (row.scopeType === "UNIT" && row.scopeId ? unitNames.get(row.scopeId) : null)],
      ["scopeId", "Identyfikator zakresu", (row) => row.scopeId],
      ["validFrom", "Ważna od", (row) => row.validFrom],
      ["validUntil", "Ważna do", (row) => row.validUntil],
      ["grantedBy", "Kto nadał", (row) => account(row.grantedByAccountId)],
      ["createdAt", "Data nadania", (row) => row.createdAt],
    ],
  );

  await table(
    "aplikacje",
    "Dostęp firmy do aplikacji",
    pages<Prisma.EntitlementModel>((tx, after) => tx.entitlement.findMany(byId(after))),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["application", "Aplikacja", (row) => product(row.productId)],
      ["status", "Stan", (row) => ENTITLEMENT_STATUS[row.status]],
      ["sourceType", "Podstawa", (row) => ENTITLEMENT_SOURCE[row.sourceType]],
      ["startsAt", "Od", (row) => row.startsAt],
      ["endsAt", "Do", (row) => row.endsAt],
    ],
  );

  await table(
    "dostep-do-aplikacji",
    "Kto ma włączoną którą aplikację",
    pages<Prisma.AppAccessModel>((tx, after) => tx.appAccess.findMany(byId(after))),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["employee", "Osoba", (row) => account(row.accountId)],
      ["accountId", "Identyfikator konta", (row) => row.accountId],
      ["application", "Aplikacja", (row) => product(row.productId)],
      ["status", "Stan", (row) => APP_ACCESS_STATUS[row.status]],
      ["grantedBy", "Kto włączył", (row) => account(row.grantedByAccountId)],
      ["createdAt", "Data włączenia", (row) => row.createdAt],
      ["revokedAt", "Data wyłączenia", (row) => row.revokedAt],
    ],
  );

  const limits = new Map(customLimits.map(({ limitKey, value }) => [limitKey, value]));
  const defaultLimit = options.storageLimitBytes ?? DEFAULT_STORAGE_LIMIT_BYTES;
  await table(
    "miejsce-na-pliki",
    "Miejsce zajęte przez pliki w każdej aplikacji",
    pages<Prisma.UsageRecordModel>((tx, after) => tx.usageRecord.findMany(byId(after))),
    [
      ["application", "Aplikacja", (row) => product(row.productId)],
      ["used", "Zajęte (bajty)", (row) => row.used],
      ["limit", "Limit całej firmy (bajty)", (row) => limits.get(row.limitKey) ?? defaultLimit],
      ["measuredAt", "Data pomiaru", (row) => row.measuredAt],
    ],
  );

  const removals = async function* () {
    const requests = pages<Prisma.DataRequestGetPayload<{ include: { parts: true } }>>((tx, after) =>
      tx.dataRequest.findMany({ ...byId(after), include: { parts: true } }),
    );
    for await (const request of requests) {
      if (request.parts.length === 0) yield { request, part: null };
      else yield* request.parts.map((part) => ({ request, part }));
    }
  };
  await table("usuniecia-danych-osob", "Zlecenia usunięcia danych osób z odpowiedzią każdej aplikacji", removals(), [
    ["requestId", "Identyfikator zlecenia", ({ request }) => request.id],
    ["employee", "Osoba", ({ request }) => person(request.employeeId)],
    ["employeeId", "Identyfikator osoby", ({ request }) => request.employeeId],
    ["status", "Stan zlecenia", ({ request }) => DATA_REQUEST_STATUS[request.status]],
    ["createdAt", "Data zlecenia", ({ request }) => request.createdAt],
    ["completedAt", "Data zakończenia", ({ request }) => request.completedAt],
    ["application", "Aplikacja", ({ part }) => part && product(part.productId)],
    ["applicationStatus", "Stan w aplikacji", ({ part }) => part && DATA_REQUEST_STATUS[part.status]],
    [
      "retentionReason",
      "Co zostało z mocy prawa",
      ({ part }) => part?.retentionReason && RETENTION_REASON[part.retentionReason],
    ],
    ["retainedUntil", "Zostaje do", ({ part }) => part && day(part.retainedUntil)],
  ]);

  await table(
    "eksporty-danych",
    "Zlecone eksporty danych firmy, także ten",
    pages<Prisma.DataExportModel>((tx, after) => tx.dataExport.findMany(byId(after))),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["requestedBy", "Kto zlecił", (row) => account(row.requestedByAccountId)],
      ["status", "Stan", (row) => DATA_EXPORT_STATUS[row.status]],
      ["createdAt", "Data zlecenia", (row) => row.createdAt],
      ["readyAt", "Data przygotowania", (row) => row.readyAt],
      ["expiresAt", "Pliki dostępne do", (row) => row.expiresAt],
    ],
  );

  const supportAccess = async function* () {
    const grants = pages<Prisma.SupportAccessGrantGetPayload<{ include: { products: true } }>>((tx, after) =>
      tx.supportAccessGrant.findMany({ ...byId(after), include: { products: true } }),
    );
    for await (const grant of grants) yield* grant.products.map(({ productId }) => ({ grant, productId }));
  };
  await table(
    "dostep-serwisowy",
    "Zgody na wgląd zespołu Monorise w aplikacje firmy, osobny wiersz na aplikację",
    supportAccess(),
    [
      ["id", "Identyfikator zgody", ({ grant }) => grant.id],
      ["application", "Aplikacja", ({ productId }) => product(productId)],
      ["kind", "Rodzaj", ({ grant }) => SUPPORT_ACCESS_KIND[grant.kind]],
      ["status", "Stan", ({ grant }) => SUPPORT_ACCESS_STATUS[grant.status]],
      ["reason", "Powód", ({ grant }) => grant.reason],
      ["grantedBy", "Kto udzielił", ({ grant }) => account(grant.grantedByAccountId)],
      ["startsAt", "Od", ({ grant }) => grant.startsAt],
      ["expiresAt", "Do", ({ grant }) => grant.expiresAt],
      ["revokedBy", "Kto odwołał", ({ grant }) => grant.revokedByOperatorName ?? account(grant.revokedByAccountId)],
      ["revokedAt", "Data odwołania", ({ grant }) => grant.revokedAt],
    ],
  );

  await table(
    "wejscia-serwisowe",
    "Wejścia zespołu Monorise do aplikacji firmy w trybie wsparcia",
    pages<Prisma.SupportAccessEntryModel>((tx, after) => tx.supportAccessEntry.findMany(byId(after))),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["grantId", "Identyfikator zgody", (row) => row.grantId],
      ["application", "Aplikacja", (row) => product(row.productId)],
      ["operator", "Kto z Monorise", (row) => row.operatorName],
      ["createdAt", "Kiedy", (row) => row.createdAt],
      ["enteredAt", "Kiedy otwarto aplikację", (row) => row.enteredAt],
    ],
  );

  await table(
    "powiadomienia",
    "Zmienione ustawienia powiadomień; bez wpisu powiadomienie jest włączone",
    pages<Prisma.NotificationPreferenceModel>((tx, after) => tx.notificationPreference.findMany(byId(after))),
    [
      ["employee", "Osoba", (row) => account(row.accountId)],
      ["accountId", "Identyfikator konta", (row) => row.accountId],
      ["category", "Rodzaj", (row) => CATEGORY_NAMES.get(row.category) ?? row.category],
      ["channel", "Kanał", (row) => (row.channel === "EMAIL" ? "E-mail" : "Telefon")],
      ["enabled", "Włączone", (row) => row.enabled],
      ["updatedAt", "Ostatnia zmiana", (row) => row.updatedAt],
    ],
  );

  await table(
    "dziennik",
    "Dziennik zdarzeń firmy: kto, co i kiedy zmienił",
    // Kolejność po czasie, bo tylko taki indeks ma dziennik; `gte` pozwala bazie zacząć od właściwego miejsca
    pages<Prisma.AuditLogModel>((tx, after) =>
      tx.auditLog.findMany({
        where: {
          organizationId,
          ...(after && {
            createdAt: { gte: after.createdAt },
            OR: [{ createdAt: { gt: after.createdAt } }, { id: { gt: after.id } }],
          }),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: pageSize,
      }),
    ),
    [
      ["id", "Identyfikator", (row) => row.id],
      ["createdAt", "Czas", (row) => row.createdAt],
      ["actorType", "Rodzaj sprawcy", (row) => ACTOR_TYPE[row.actorType]],
      ["actor", "Kto", (row) => row.actorOperatorName ?? account(row.actorAccountId)],
      ["actorAccountId", "Identyfikator konta", (row) => row.actorAccountId],
      ["application", "Aplikacja", (row) => row.productId && product(row.productId)],
      ["action", "Zdarzenie", (row) => getAuditActionLabel(row.action, row.metadata)],
      ["actionKey", "Kod zdarzenia", (row) => row.action],
      ["resourceType", "Rodzaj zasobu", (row) => row.resourceType],
      ["resourceId", "Identyfikator zasobu", (row) => row.resourceId],
      ["details", "Szczegóły", (row) => JSON.stringify(sanitizeAuditMetadata(row.metadata))],
      ["ipAddress", "Adres IP", (row) => row.ipAddress],
      ["userAgent", "Przeglądarka", (row) => row.userAgent],
      ["supportAccessGrantId", "Identyfikator zgody serwisowej", (row) => row.supportAccessGrantId],
    ],
  );
}
