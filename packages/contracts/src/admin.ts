/**
 * Wejście administracyjne Core API (`/core/admin/v1`) dla operatorów Monorise w MonoriseAdmin (ADR-0025, ADR-0040,
 * ADR-0119). Osobny moduł (`@core/contracts/admin`), tak jak osobne są trasy: produkty i Portal ich nie widzą.
 */
import { productNameSchema } from "@monorise-team/permissions";
import { z } from "zod";
import { AccountStatus, DomainStatus, OrganizationStatus } from "./index.js";
import { Invoice } from "./invoices.js";
import { SUPPORT_ACCESS_REASON_MAX_LENGTH, SupportAccessGrant, SupportAccessProducts } from "./support-access.js";

export const ADMIN_API_PREFIX = "/core/admin/v1";

/** Klient OAuth panelu operatorów w ich osobnym logowaniu. MonoriseAdmin nie jest produktem ani klientem Core. */
export const ADMIN_CLIENT_ID = "monorise-admin";

const OPERATOR_NAME_MAX_LENGTH = 120;

/**
 * Pola tokenu operatora (ADR-0025). Wydaje go osobne logowanie operatorów, więc ma innego wystawcę i odbiorcę niż
 * tokeny klientów i nigdy nie ma firmy.
 */
export const OperatorTokenClaims = z.object({
  sub: z.uuid(),
  azp: z.literal(ADMIN_CLIENT_ID),
  operator_name: z.string().trim().min(1).max(OPERATOR_NAME_MAX_LENGTH),
  org_id: z.never().optional(),
  iat: z.number(),
  exp: z.number(),
});
export type OperatorTokenClaims = z.infer<typeof OperatorTokenClaims>;

export const OperatorRef = z.object({
  operatorId: z.uuid(),
  /** Imię i nazwisko z chwili, w której operator to zrobił. */
  name: z.string(),
});
export type OperatorRef = z.infer<typeof OperatorRef>;

export const AdminOrganizationRef = z.object({ id: z.uuid(), name: z.string() });
export type AdminOrganizationRef = z.infer<typeof AdminOrganizationRef>;

export const AdminOrganization = AdminOrganizationRef.extend({
  status: OrganizationStatus,
  primaryDomain: z.string().nullable(),
  activeAccounts: z.number().int().nonnegative(),
  /** Aplikacje, do których firma ma teraz dostęp. */
  products: z.array(z.object({ key: productNameSchema, name: z.string() })),
  createdAt: z.iso.datetime(),
});
export type AdminOrganization = z.infer<typeof AdminOrganization>;

export const AdminOrganizationOwner = z.object({
  accountId: z.uuid(),
  name: z.string(),
  email: z.string(),
  status: AccountStatus,
  mfaEnabled: z.boolean(),
  lastLoginAt: z.iso.datetime().nullable(),
});
export type AdminOrganizationOwner = z.infer<typeof AdminOrganizationOwner>;

export const AdminOrganizationDetails = AdminOrganization.extend({
  domains: z.array(
    z.object({
      domain: z.string(),
      status: DomainStatus,
      isPrimary: z.boolean(),
    }),
  ),
  /** `null`, zanim założyciel firmy potwierdzi adres e-mail. */
  owner: AdminOrganizationOwner.nullable(),
  /** Kiedy dane firmy zostaną usunięte po końcu umowy (ADR-0120). */
  deletionScheduledAt: z.iso.datetime().nullable(),
});
export type AdminOrganizationDetails = z.infer<typeof AdminOrganizationDetails>;

export const AdminSupportAccessGrant = SupportAccessGrant.extend({ organization: AdminOrganizationRef });
export type AdminSupportAccessGrant = z.infer<typeof AdminSupportAccessGrant>;

/** Wejście operatora do jednej aplikacji ze zgody; kto wchodzi, Core wie z tokenu. */
export const CreateSupportAccessEntry = z.object({ product: productNameSchema }).strict();
export type CreateSupportAccessEntry = z.infer<typeof CreateSupportAccessEntry>;

export const EMERGENCY_ACCESS_MAX_HOURS = 24;
/** Ile godzin prośba czeka na drugiego operatora. */
export const EMERGENCY_ACCESS_REQUEST_TTL_HOURS = 24;
export const OPERATOR_REASON_MIN_LENGTH = 10;

const operatorReason = (what: string) =>
  z
    .string()
    .trim()
    .min(OPERATOR_REASON_MIN_LENGTH, `Opisz ${what} (co najmniej ${OPERATOR_REASON_MIN_LENGTH} znaków)`)
    .max(SUPPORT_ACCESS_REASON_MAX_LENGTH, `Opis może mieć co najwyżej ${SUPPORT_ACCESS_REASON_MAX_LENGTH} znaków`);

export const CreateEmergencyAccessRequest = z
  .object({
    products: SupportAccessProducts,
    durationHours: z
      .number()
      .int("Podaj pełne godziny")
      .min(1, "Dostęp trwa co najmniej 1 godzinę")
      .max(EMERGENCY_ACCESS_MAX_HOURS, `Dostęp awaryjny trwa najwyżej ${EMERGENCY_ACCESS_MAX_HOURS} godziny`),
    /** Zobaczy go Owner firmy w e-mailu i w dzienniku. */
    reason: operatorReason("powód"),
  })
  .strict();
export type CreateEmergencyAccessRequest = z.infer<typeof CreateEmergencyAccessRequest>;

export const EMERGENCY_ACCESS_STATUSES = ["PENDING", "APPROVED", "REJECTED", "EXPIRED"] as const;
export const EmergencyAccessStatus = z.enum(EMERGENCY_ACCESS_STATUSES);
export type EmergencyAccessStatus = z.infer<typeof EmergencyAccessStatus>;

export const EmergencyAccessRequest = z.object({
  id: z.uuid(),
  organization: AdminOrganizationRef,
  /** `EXPIRED`, gdy nikt nie zdecydował przed `expiresAt`. */
  status: EmergencyAccessStatus,
  products: z.array(z.object({ key: productNameSchema, name: z.string() })),
  durationHours: z.number().int(),
  reason: z.string(),
  requestedBy: OperatorRef,
  createdAt: z.iso.datetime(),
  /** Do kiedy drugi operator może ją zatwierdzić. */
  expiresAt: z.iso.datetime(),
  decidedBy: OperatorRef.nullable(),
  decidedAt: z.iso.datetime().nullable(),
  /** Dostęp, który powstał po zatwierdzeniu. */
  grantId: z.uuid().nullable(),
});
export type EmergencyAccessRequest = z.infer<typeof EmergencyAccessRequest>;

export const ResetOwnerMfa = z
  .object({
    /** Kogo sprawdził operator; gdy Ownerem jest już ktoś inny, Core odmówi. */
    ownerAccountId: z.uuid(),
    /** Jak sprawdzono tożsamość; trafia do dziennika firmy. */
    identityCheck: operatorReason("sposób sprawdzenia tożsamości"),
  })
  .strict();
export type ResetOwnerMfa = z.infer<typeof ResetOwnerMfa>;

export const OwnerMfaReset = z.object({
  accountId: z.uuid(),
  removedTotp: z.boolean(),
  removedPasskeys: z.number().int().nonnegative(),
  revokedSessions: z.number().int().nonnegative(),
});
export type OwnerMfaReset = z.infer<typeof OwnerMfaReset>;

/** Faktura w panelu operatorów: razem z tym, kto ją dodał. */
export const AdminInvoice = Invoice.extend({ createdBy: OperatorRef });
export type AdminInvoice = z.infer<typeof AdminInvoice>;

/**
 * Faktura firmy, której dane już usunięto po końcu umowy (ADR-0120). Core trzyma ją do końca terminu dla dokumentów
 * księgowych, a dawną firmę opisują już tylko dane nabywcy z faktury.
 */
export const RetainedInvoice = AdminInvoice.extend({
  organizationId: z.uuid(),
  /** Ostatni dzień przechowywania; potem Core usuwa fakturę razem z plikami. */
  deleteAfter: z.iso.date(),
});
export type RetainedInvoice = z.infer<typeof RetainedInvoice>;
