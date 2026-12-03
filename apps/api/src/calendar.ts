import {
  CORE_PERMISSIONS,
  organizationCalendarUpdated,
  polishPublicHolidays,
  polishSaturdayHolidays,
  type ApiErrorBody,
  type CalendarDay,
  type CreateOrganizationDayOff,
  type DirectoryCalendar,
  type ErrorCode,
  type OrganizationCalendar,
  type OrganizationDayOff,
} from "@core/contracts";
import { uuidv7, type Tx } from "@core/db";
import type { FastifyRequest } from "fastify";
import { writeAudit, type AuditActorAccount } from "./audit.js";
import { assertCorePermission, loadPermissionSnapshot, type AuthzSubject } from "./authorization.js";
import { emitCoreEvent } from "./outbox.js";

export class CalendarError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details: ApiErrorBody["details"] = [],
  ) {
    super(message);
  }
}

export interface StoredOrganizationDayOff {
  id: string;
  date: Date;
  name: string;
}

function isUniqueViolation(error: unknown): boolean {
  const err = error as { code?: string; message?: string } | null;
  if (err?.code === "P2002" || err?.code === "23505") return true;
  return /duplicate key value violates unique constraint/i.test(String(err?.message ?? ""));
}

/** Zamienia datę `RRRR-MM-DD` na obiekt `Date` w północy UTC (dla kolumny PostgreSQL `DATE`). */
export function parseIsoDateToUtc(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}

/** Formatuje datę `DATE` zwróconą przez Prismę (północ UTC) z powrotem do `RRRR-MM-DD`. */
export function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Łączy polskie święta ustawowe i dni wolne firmy w posortowaną listę dni kalendarza roku. */
export function mergeCalendarDays(year: number, companyDaysOff: readonly StoredOrganizationDayOff[]): CalendarDay[] {
  const statutory: CalendarDay[] = polishPublicHolidays(year).map((holiday) => ({
    date: holiday.date,
    name: holiday.name,
    kind: "STATUTORY",
  }));

  const company: CalendarDay[] = companyDaysOff.map((dayOff) => ({
    date: formatUtcDate(dayOff.date),
    name: dayOff.name,
    kind: "COMPANY_DAY_OFF",
    id: dayOff.id,
  }));

  const days = [...statutory, ...company];
  days.sort((a, b) => {
    const byDate = a.date.localeCompare(b.date);
    if (byDate !== 0) return byDate;
    if (a.kind !== b.kind) return a.kind === "STATUTORY" ? -1 : 1;
    return (a.id ?? "").localeCompare(b.id ?? "");
  });
  return days;
}

async function listOrganizationDaysOffForYear(
  tx: Tx,
  organizationId: string,
  year: number,
): Promise<StoredOrganizationDayOff[]> {
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const nextYearStart = new Date(Date.UTC(year + 1, 0, 1));
  return tx.organizationDayOff.findMany({
    where: {
      organizationId,
      date: { gte: yearStart, lt: nextYearStart },
    },
    select: { id: true, date: true, name: true },
    orderBy: [{ date: "asc" }, { id: "asc" }],
  });
}

/** Zwraca roczny kalendarz dni wolnych firmy dla Portalu (ze świętami ustawowymi w sobotę jako podpowiedzią). */
export async function getOrganizationCalendar(
  tx: Tx,
  organizationId: string,
  year: number,
): Promise<OrganizationCalendar> {
  const rows = await listOrganizationDaysOffForYear(tx, organizationId, year);
  return {
    year,
    days: mergeCalendarDays(year, rows),
    weekendHolidays: polishSaturdayHolidays(year).map(({ date, name }) => ({ date, name })),
  };
}

/** Zwraca roczny kalendarz dni wolnych firmy dla serwerów produktów (bez podpowiedzi `weekendHolidays`). */
export async function getDirectoryCalendar(tx: Tx, organizationId: string, year: number): Promise<DirectoryCalendar> {
  const rows = await listOrganizationDaysOffForYear(tx, organizationId, year);
  return {
    year,
    days: mergeCalendarDays(year, rows),
  };
}

/** Dodaje dzień wolny firmy (ADR-0107), zapisuje wpis audytu i publikuje zdarzenie `organization.calendar.updated`. */
export async function createOrganizationDayOff(
  tx: Tx,
  request: FastifyRequest,
  who: AuthzSubject & AuditActorAccount,
  input: CreateOrganizationDayOff,
): Promise<OrganizationDayOff> {
  const snapshot = await loadPermissionSnapshot(tx, who);
  assertCorePermission(snapshot, CORE_PERMISSIONS.keys["organization.manage"], {});

  const dateUtc = parseIsoDateToUtc(input.date);
  const year = Number(input.date.slice(0, 4));

  const existing = await tx.organizationDayOff.findUnique({
    where: {
      organizationId_date: {
        organizationId: who.organizationId,
        date: dateUtc,
      },
    },
    select: { id: true },
  });
  if (existing) {
    throw new CalendarError(409, "CONFLICT", "Ten dzień jest już wyznaczony jako dzień wolny firmy");
  }

  let created;
  try {
    created = await tx.organizationDayOff.create({
      data: {
        id: uuidv7(),
        organizationId: who.organizationId,
        date: dateUtc,
        name: input.name,
        createdByAccountId: who.accountId,
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CalendarError(409, "CONFLICT", "Ten dzień jest już wyznaczony jako dzień wolny firmy");
    }
    throw error;
  }

  const updatedOrg = await tx.organization.update({
    where: { id: who.organizationId },
    data: { version: { increment: 1 } },
    select: { id: true, version: true },
  });

  await emitCoreEvent(
    tx,
    organizationCalendarUpdated,
    {
      organizationId: updatedOrg.id,
      resourceType: "organization",
      resourceId: updatedOrg.id,
      resourceVersion: updatedOrg.version,
    },
    { year },
  );

  await writeAudit(tx, request, who, {
    action: "organization.day_off.created",
    resourceType: "organization_day_off",
    resourceId: created.id,
    metadata: { date: input.date, name: created.name, year },
  });

  return {
    id: created.id,
    date: formatUtcDate(created.date),
    name: created.name,
    createdByAccountId: created.createdByAccountId,
    createdAt: created.createdAt.toISOString(),
  };
}

/** Usuwa dzień wolny firmy (ADR-0107), zapisuje wpis audytu i publikuje zdarzenie `organization.calendar.updated`. */
export async function deleteOrganizationDayOff(
  tx: Tx,
  request: FastifyRequest,
  who: AuthzSubject & AuditActorAccount,
  dayOffId: string,
): Promise<void> {
  const snapshot = await loadPermissionSnapshot(tx, who);
  assertCorePermission(snapshot, CORE_PERMISSIONS.keys["organization.manage"], {});

  const existing = await tx.organizationDayOff.findUnique({
    where: { id: dayOffId },
    select: { id: true, date: true, name: true },
  });
  if (!existing) {
    throw new CalendarError(404, "NOT_FOUND", "Nie znaleziono dnia wolnego firmy");
  }

  const deleted = await tx.organizationDayOff.deleteMany({
    where: { id: existing.id },
  });
  if (deleted.count === 0) {
    throw new CalendarError(404, "NOT_FOUND", "Nie znaleziono dnia wolnego firmy");
  }

  const date = formatUtcDate(existing.date);
  const year = Number(date.slice(0, 4));

  const updatedOrg = await tx.organization.update({
    where: { id: who.organizationId },
    data: { version: { increment: 1 } },
    select: { id: true, version: true },
  });

  await emitCoreEvent(
    tx,
    organizationCalendarUpdated,
    {
      organizationId: updatedOrg.id,
      resourceType: "organization",
      resourceId: updatedOrg.id,
      resourceVersion: updatedOrg.version,
    },
    { year },
  );

  await writeAudit(tx, request, who, {
    action: "organization.day_off.deleted",
    resourceType: "organization_day_off",
    resourceId: existing.id,
    metadata: { date, name: existing.name, year },
  });
}
