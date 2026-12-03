import { describe, expect, it } from "vitest";
import {
  CalendarDate,
  CalendarDay,
  CalendarYear,
  CreateOrganizationDayOff,
  DirectoryCalendar,
  easterSunday,
  isIsoDateSaturday,
  isValidIsoCalendarDate,
  ORGANIZATION_DAY_OFF_NAME_MAX_LENGTH,
  OrganizationCalendar,
  OrganizationDayOff,
  polishPublicHolidays,
  polishSaturdayHolidays,
} from "../src/index.js";

const UUID_1 = "0193a5b2-7c3d-7e4f-8a1b-2c3d4e5f6a7b";

describe("polskie święta ustawowe (ADR-0107)", () => {
  it("wylicza Niedzielę Wielkanocną dla wybranych lat", () => {
    expect(easterSunday(2024)).toBe("2024-03-31");
    expect(easterSunday(2025)).toBe("2025-04-20");
    expect(easterSunday(2026)).toBe("2026-04-05");
    expect(easterSunday(2027)).toBe("2027-03-28");
    expect(easterSunday(2028)).toBe("2028-04-16");
  });

  it("zwraca 13 świąt dla 2024 roku (bez Wigilii 24 grudnia), posortowanych po dacie", () => {
    const holidays = polishPublicHolidays(2024);
    expect(holidays).toHaveLength(13);
    expect(holidays).toEqual([
      { date: "2024-01-01", name: "Nowy Rok" },
      { date: "2024-01-06", name: "Święto Trzech Króli" },
      { date: "2024-03-31", name: "Niedziela Wielkanocna" },
      { date: "2024-04-01", name: "Poniedziałek Wielkanocny" },
      { date: "2024-05-01", name: "Święto Pracy" },
      { date: "2024-05-03", name: "Święto Konstytucji 3 Maja" },
      { date: "2024-05-19", name: "Zielone Świątki" },
      { date: "2024-05-30", name: "Boże Ciało" },
      { date: "2024-08-15", name: "Wniebowzięcie Najświętszej Maryi Panny" },
      { date: "2024-11-01", name: "Wszystkich Świętych" },
      { date: "2024-11-11", name: "Narodowe Święto Niepodległości" },
      { date: "2024-12-25", name: "Pierwszy dzień Bożego Narodzenia" },
      { date: "2024-12-26", name: "Drugi dzień Bożego Narodzenia" },
    ]);
    expect(holidays.some((h) => h.date === "2024-12-24")).toBe(false);
  });

  it("zwraca 14 świąt dla 2025 roku (z Wigilią 24 grudnia i Wielkanocą 20 kwietnia)", () => {
    const holidays = polishPublicHolidays(2025);
    expect(holidays).toHaveLength(14);
    expect(holidays).toEqual([
      { date: "2025-01-01", name: "Nowy Rok" },
      { date: "2025-01-06", name: "Święto Trzech Króli" },
      { date: "2025-04-20", name: "Niedziela Wielkanocna" },
      { date: "2025-04-21", name: "Poniedziałek Wielkanocny" },
      { date: "2025-05-01", name: "Święto Pracy" },
      { date: "2025-05-03", name: "Święto Konstytucji 3 Maja" },
      { date: "2025-06-08", name: "Zielone Świątki" },
      { date: "2025-06-19", name: "Boże Ciało" },
      { date: "2025-08-15", name: "Wniebowzięcie Najświętszej Maryi Panny" },
      { date: "2025-11-01", name: "Wszystkich Świętych" },
      { date: "2025-11-11", name: "Narodowe Święto Niepodległości" },
      { date: "2025-12-24", name: "Wigilia Bożego Narodzenia" },
      { date: "2025-12-25", name: "Pierwszy dzień Bożego Narodzenia" },
      { date: "2025-12-26", name: "Drugi dzień Bożego Narodzenia" },
    ]);
  });

  it("zwraca 14 świąt dla 2026 roku (Wielkanoc 5 kwietnia, 15 sierpnia i 26 grudnia w sobotę)", () => {
    const holidays = polishPublicHolidays(2026);
    expect(holidays).toHaveLength(14);
    expect(holidays).toEqual([
      { date: "2026-01-01", name: "Nowy Rok" },
      { date: "2026-01-06", name: "Święto Trzech Króli" },
      { date: "2026-04-05", name: "Niedziela Wielkanocna" },
      { date: "2026-04-06", name: "Poniedziałek Wielkanocny" },
      { date: "2026-05-01", name: "Święto Pracy" },
      { date: "2026-05-03", name: "Święto Konstytucji 3 Maja" },
      { date: "2026-05-24", name: "Zielone Świątki" },
      { date: "2026-06-04", name: "Boże Ciało" },
      { date: "2026-08-15", name: "Wniebowzięcie Najświętszej Maryi Panny" },
      { date: "2026-11-01", name: "Wszystkich Świętych" },
      { date: "2026-11-11", name: "Narodowe Święto Niepodległości" },
      { date: "2026-12-24", name: "Wigilia Bożego Narodzenia" },
      { date: "2026-12-25", name: "Pierwszy dzień Bożego Narodzenia" },
      { date: "2026-12-26", name: "Drugi dzień Bożego Narodzenia" },
    ]);

    expect(isIsoDateSaturday("2026-08-15")).toBe(true);
    expect(isIsoDateSaturday("2026-08-14")).toBe(false);
    expect(polishSaturdayHolidays(2026)).toEqual([
      { date: "2026-08-15", name: "Wniebowzięcie Najświętszej Maryi Panny" },
      { date: "2026-12-26", name: "Drugi dzień Bożego Narodzenia" },
    ]);
    expect(polishSaturdayHolidays(2025)).toEqual([
      { date: "2025-05-03", name: "Święto Konstytucji 3 Maja" },
      { date: "2025-11-01", name: "Wszystkich Świętych" },
    ]);
  });

  it("odrzuca nieprawidłowe lata w funkcjach kalendarza", () => {
    expect(() => easterSunday(2026.5)).toThrow(RangeError);
    expect(() => easterSunday(1500)).toThrow(RangeError);
    expect(() => polishPublicHolidays(NaN)).toThrow(RangeError);
  });
});

describe("schematy kalendarza dni wolnych firmy", () => {
  it("waliduje rok, datę kalendarzową oraz żądanie i odpowiedzi API", () => {
    expect(CalendarYear.parse(2026)).toBe(2026);
    expect(CalendarYear.safeParse(1969).success).toBe(false);
    expect(CalendarYear.safeParse(2101).success).toBe(false);
    expect(CalendarYear.safeParse(2026.5).success).toBe(false);

    expect(isValidIsoCalendarDate("2024-02-29")).toBe(true);
    expect(isValidIsoCalendarDate("2026-02-29")).toBe(false);
    expect(isValidIsoCalendarDate("2026-02-30")).toBe(false);
    expect(isValidIsoCalendarDate("2026-13-01")).toBe(false);
    expect(isValidIsoCalendarDate("2026-8-14")).toBe(false);

    expect(CalendarDate.parse("2026-08-14")).toBe("2026-08-14");
    expect(CalendarDate.safeParse("2026-02-29").success).toBe(false);
    expect(CalendarDate.safeParse("2026-02-30").success).toBe(false);
    expect(CalendarDate.safeParse("14.08.2026").success).toBe(false);
    expect(CalendarDate.safeParse("1969-12-31").success).toBe(false);

    expect(CreateOrganizationDayOff.parse({ date: "2026-08-14", name: "  Dzień wolny za 15 sierpnia  " })).toEqual({
      date: "2026-08-14",
      name: "Dzień wolny za 15 sierpnia",
    });
    expect(CreateOrganizationDayOff.safeParse({ date: "2026-08-14", name: "   " }).success).toBe(false);
    expect(
      CreateOrganizationDayOff.safeParse({
        date: "2026-08-14",
        name: "x".repeat(ORGANIZATION_DAY_OFF_NAME_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(CreateOrganizationDayOff.safeParse({ date: "2026-08-14", name: "Wolne", extra: true }).success).toBe(false);

    const companyDay = CalendarDay.parse({
      date: "2026-08-14",
      name: "Dzień wolny za 15 sierpnia",
      kind: "COMPANY_DAY_OFF",
      id: UUID_1,
    });
    expect(companyDay.id).toBe(UUID_1);

    const statutoryDay = CalendarDay.parse({
      date: "2026-08-15",
      name: "Wniebowzięcie Najświętszej Maryi Panny",
      kind: "STATUTORY",
    });
    expect(statutoryDay.id).toBeUndefined();

    expect(
      OrganizationCalendar.parse({
        year: 2026,
        days: [companyDay, statutoryDay],
        weekendHolidays: [{ date: "2026-08-15", name: "Wniebowzięcie Najświętszej Maryi Panny" }],
      }).weekendHolidays,
    ).toHaveLength(1);

    expect(DirectoryCalendar.parse({ year: 2026, days: [companyDay, statutoryDay] }).days).toHaveLength(2);
    expect(
      OrganizationDayOff.parse({
        id: UUID_1,
        date: "2026-08-14",
        name: "Dzień wolny za 15 sierpnia",
        createdByAccountId: UUID_1,
        createdAt: "2026-12-03T10:00:00.000Z",
      }).date,
    ).toBe("2026-08-14");
  });
});
