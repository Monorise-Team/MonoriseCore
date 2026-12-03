import { z } from "zod";

/** Minimalny obsługiwany rok w kalendarzu Core API. */
export const MIN_CALENDAR_YEAR = 2000;

/** Maksymalny obsługiwany rok w kalendarzu Core API. */
export const MAX_CALENDAR_YEAR = 2100;

/** Maksymalna długość nazwy dnia wolnego wyznaczonego przez firmę (ADR-0107). */
export const ORGANIZATION_DAY_OFF_NAME_MAX_LENGTH = 120;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Stałe polskie dni ustawowo wolne od pracy (`[miesiąc, dzień, nazwa]`), bez Wigilii wprowadzonej od 2025 roku. */
const FIXED_POLISH_HOLIDAYS: readonly (readonly [number, number, string])[] = [
  [1, 1, "Nowy Rok"],
  [1, 6, "Święto Trzech Króli"],
  [5, 1, "Święto Pracy"],
  [5, 3, "Święto Konstytucji 3 Maja"],
  [8, 15, "Wniebowzięcie Najświętszej Maryi Panny"],
  [11, 1, "Wszystkich Świętych"],
  [11, 11, "Narodowe Święto Niepodległości"],
  [12, 25, "Pierwszy dzień Bożego Narodzenia"],
  [12, 26, "Drugi dzień Bożego Narodzenia"],
];

/** Rok, od którego Wigilia Bożego Narodzenia (24 grudnia) jest w Polsce dniem ustawowo wolnym od pracy. */
const CHRISTMAS_EVE_HOLIDAY_SINCE_YEAR = 2025;

export interface PublicHoliday {
  readonly date: string;
  readonly name: string;
}

function assertGregorianYear(year: number): void {
  if (!Number.isInteger(year) || year < 1583 || year > 9999) {
    throw new RangeError(`Nieprawidłowy rok kalendarza gregoriańskiego: ${String(year)}`);
  }
}

function formatDateParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Niedziela Wielkanocna (algorytm Meeusa/Jonesa/Butchera) w formacie `RRRR-MM-DD`. */
export function easterSunday(year: number): string {
  assertGregorianYear(year);
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return formatDateParts(year, month, day);
}

/**
 * Zwraca posortowaną rosnąco listę polskich dni ustawowo wolnych od pracy w podanym roku (ADR-0107):
 * - 9 świąt stałych (oraz Wigilia Bożego Narodzenia 24 grudnia od 2025 roku — łącznie 14 dni od 2025, 13 wcześniej),
 * - 4 święta ruchome zależne od Wielkanocy (Niedziela i Poniedziałek Wielkanocny, Zielone Świątki +49, Boże Ciało +60).
 */
export function polishPublicHolidays(year: number): PublicHoliday[] {
  assertGregorianYear(year);
  const holidays: PublicHoliday[] = FIXED_POLISH_HOLIDAYS.map(([month, day, name]) => ({
    date: formatDateParts(year, month, day),
    name,
  }));

  if (year >= CHRISTMAS_EVE_HOLIDAY_SINCE_YEAR) {
    holidays.push({
      date: formatDateParts(year, 12, 24),
      name: "Wigilia Bożego Narodzenia",
    });
  }

  const easter = easterSunday(year);
  holidays.push(
    { date: easter, name: "Niedziela Wielkanocna" },
    { date: addDaysToIsoDate(easter, 1), name: "Poniedziałek Wielkanocny" },
    { date: addDaysToIsoDate(easter, 49), name: "Zielone Świątki" },
    { date: addDaysToIsoDate(easter, 60), name: "Boże Ciało" },
  );

  holidays.sort((a, b) => a.date.localeCompare(b.date));
  return holidays;
}

/** Sprawdza, czy data w formacie `RRRR-MM-DD` wypada w sobotę. */
export function isIsoDateSaturday(date: string): boolean {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay() === 6;
}

/** Polskie święta ustawowe przypadające w sobotę w danym roku (podpowiedź do wyznaczenia dnia wolnego z art. 130 § 2 KP). */
export function polishSaturdayHolidays(year: number): PublicHoliday[] {
  return polishPublicHolidays(year).filter((holiday) => isIsoDateSaturday(holiday.date));
}

/** Sprawdza, czy ciąg znaków jest poprawną, istniejącą datą kalendarzową `RRRR-MM-DD` w obsługiwanym zakresie lat. */
export function isValidIsoCalendarDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_CALENDAR_YEAR || year > MAX_CALENDAR_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

/** Rok kalendarzowy w Core API (`1970–2100`). */
export const CalendarYear = z
  .number()
  .int("Rok musi być liczbą całkowitą")
  .min(MIN_CALENDAR_YEAR, `Rok nie może być wcześniejszy niż ${MIN_CALENDAR_YEAR}`)
  .max(MAX_CALENDAR_YEAR, `Rok nie może być późniejszy niż ${MAX_CALENDAR_YEAR}`);
export type CalendarYear = z.infer<typeof CalendarYear>;

/** Data kalendarzowa w formacie `RRRR-MM-DD` (bez strefy czasowej, walidowana kalendarzowo). */
export const CalendarDate = z.iso
  .date("Podaj poprawną datę w formacie RRRR-MM-DD")
  .refine(
    isValidIsoCalendarDate,
    `Podaj poprawną datę kalendarzową w latach ${MIN_CALENDAR_YEAR}–${MAX_CALENDAR_YEAR}`,
  );
export type CalendarDate = z.infer<typeof CalendarDate>;

export const CALENDAR_DAY_KINDS = ["STATUTORY", "COMPANY_DAY_OFF"] as const;
export const CalendarDayKind = z.enum(CALENDAR_DAY_KINDS);
export type CalendarDayKind = z.infer<typeof CalendarDayKind>;

/** Pojedynczy dzień wolny w kalendarzu firmy: święto ustawowe albo dzień wolny wyznaczony przez firmę (z `id`). */
export const CalendarDay = z.object({
  date: CalendarDate,
  name: z.string(),
  kind: CalendarDayKind,
  id: z.uuid().optional(),
});
export type CalendarDay = z.infer<typeof CalendarDay>;

/** Święto ustawowe przypadające w sobotę (do podpowiedzi w Portalu). */
export const WeekendHoliday = z.object({
  date: CalendarDate,
  name: z.string(),
});
export type WeekendHoliday = z.infer<typeof WeekendHoliday>;

/** Roczny kalendarz dni wolnych firmy zwracany dla użytkowników firmy (Portal). */
export const OrganizationCalendar = z.object({
  year: CalendarYear,
  days: z.array(CalendarDay),
  weekendHolidays: z.array(WeekendHoliday),
});
export type OrganizationCalendar = z.infer<typeof OrganizationCalendar>;

/** Roczny kalendarz dni wolnych firmy udostępniany serwerom produktów przez katalog (`core:directory.read`). */
export const DirectoryCalendar = z.object({
  year: CalendarYear,
  days: z.array(CalendarDay),
});
export type DirectoryCalendar = z.infer<typeof DirectoryCalendar>;

/** Dzień wolny wyznaczony przez firmę. */
export const OrganizationDayOff = z.object({
  id: z.uuid(),
  date: CalendarDate,
  name: z.string(),
  createdByAccountId: z.uuid().nullable(),
  createdAt: z.string(),
});
export type OrganizationDayOff = z.infer<typeof OrganizationDayOff>;

/** Treść żądania dodania dnia wolnego firmy (`POST /core/v1/organization/days-off`). */
export const CreateOrganizationDayOff = z
  .object({
    date: CalendarDate,
    name: z
      .string()
      .trim()
      .min(1, "Nazwa dnia wolnego nie może być pusta")
      .max(
        ORGANIZATION_DAY_OFF_NAME_MAX_LENGTH,
        `Nazwa dnia wolnego może mieć co najwyżej ${ORGANIZATION_DAY_OFF_NAME_MAX_LENGTH} znaków`,
      ),
  })
  .strict();
export type CreateOrganizationDayOff = z.infer<typeof CreateOrganizationDayOff>;
