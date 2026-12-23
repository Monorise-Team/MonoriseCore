import { productNameSchema } from "@monorise-team/permissions";
import { z } from "zod";

/** Zgoda na dostęp serwisowy trwa od 1 godziny do 7 dni, domyślnie 48 godzin (ADR-0119). */
export const SUPPORT_ACCESS_MIN_HOURS = 1;
export const SUPPORT_ACCESS_MAX_HOURS = 7 * 24;
export const SUPPORT_ACCESS_DEFAULT_HOURS = 48;

export const SUPPORT_ACCESS_REASON_MAX_LENGTH = 500;

/** Najwięcej aplikacji w jednej zgodzie; Monorise ma ich mniej. */
const SUPPORT_ACCESS_MAX_PRODUCTS = 20;

export const SUPPORT_ACCESS_KINDS = ["CONSENT", "EMERGENCY"] as const;
export const SupportAccessKind = z.enum(SUPPORT_ACCESS_KINDS);
export type SupportAccessKind = z.infer<typeof SupportAccessKind>;

export const SUPPORT_ACCESS_STATUSES = ["ACTIVE", "REVOKED", "EXPIRED"] as const;
export const SupportAccessStatus = z.enum(SUPPORT_ACCESS_STATUSES);
export type SupportAccessStatus = z.infer<typeof SupportAccessStatus>;

export const SupportAccessPerson = z.object({
  accountId: z.uuid(),
  /** `null`, gdy tego konta nie ma już w firmie. */
  name: z.string().nullable(),
});
export type SupportAccessPerson = z.infer<typeof SupportAccessPerson>;

export const SupportAccessGrant = z.object({
  id: z.uuid(),
  kind: SupportAccessKind,
  /** `EXPIRED` od chwili `expiresAt`, także zanim pętla w tle zapisze to w bazie. */
  status: SupportAccessStatus,
  products: z.array(z.object({ key: productNameSchema, name: z.string() })),
  reason: z.string().nullable(),
  startsAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  /** `null` tylko przy dostępie awaryjnym, którego nie udziela Owner. */
  grantedBy: SupportAccessPerson.nullable(),
  revokedAt: z.iso.datetime().nullable(),
  revokedBy: SupportAccessPerson.nullable(),
});
export type SupportAccessGrant = z.infer<typeof SupportAccessGrant>;

export const CreateSupportAccessGrant = z
  .object({
    products: z
      .array(productNameSchema)
      .min(1, "Wybierz co najmniej jedną aplikację")
      .max(SUPPORT_ACCESS_MAX_PRODUCTS)
      .refine((products) => new Set(products).size === products.length, "Aplikacja powtarza się na liście"),
    durationHours: z
      .number()
      .int("Podaj pełne godziny")
      .min(SUPPORT_ACCESS_MIN_HOURS, "Dostęp trwa co najmniej 1 godzinę")
      .max(SUPPORT_ACCESS_MAX_HOURS, "Dostęp trwa najwyżej 7 dni")
      .default(SUPPORT_ACCESS_DEFAULT_HOURS),
    reason: z
      .string()
      .trim()
      .min(1, "Powód nie może być pusty; pomiń go, jeśli nie jest potrzebny")
      .max(SUPPORT_ACCESS_REASON_MAX_LENGTH, `Powód może mieć co najwyżej ${SUPPORT_ACCESS_REASON_MAX_LENGTH} znaków`)
      .optional(),
  })
  .strict();
export type CreateSupportAccessGrant = z.infer<typeof CreateSupportAccessGrant>;

/** Prośba MonoriseAdmin o wejście operatora do jednej aplikacji ze zgody. */
export const CreateSupportAccessEntry = z
  .object({
    product: productNameSchema,
    operator: z
      .object({
        id: z.uuid(),
        /** Widzi je Owner w dzienniku i w e-mailu. */
        name: z.string().trim().min(1, "Podaj imię i nazwisko operatora").max(120),
      })
      .strict(),
  })
  .strict();
export type CreateSupportAccessEntry = z.infer<typeof CreateSupportAccessEntry>;

export const SupportAccessEntry = z.object({
  id: z.uuid(),
  /** Jednorazowy: MonoriseAdmin od razu przekazuje go formularzem do serwera logowania i nigdzie nie zapisuje. */
  ticket: z.string(),
  ticketExpiresAt: z.iso.datetime(),
  /** Koniec zgody, a więc i dostępu. */
  accessExpiresAt: z.iso.datetime(),
});
export type SupportAccessEntry = z.infer<typeof SupportAccessEntry>;
