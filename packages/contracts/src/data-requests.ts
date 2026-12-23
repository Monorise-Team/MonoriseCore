import { productNameSchema } from "@monorise-team/permissions";
import { z } from "zod";

/** Potwierdzanie zleceń danych (np. usunięcia danych osoby) przez serwer produktu (ADR-0120). */
export const DATA_REQUESTS_WRITE_SCOPE = "core:data_requests.write";

/** Produkt kadrowy: jeśli firma go używa, o końcu zatrudnienia decyduje umowa, a nie samo wyłączenie konta. */
export const HR_PRODUCT_KEY = "hirahr";

/** Rodzaje zleceń danych: usunięcie danych osoby i usunięcie całej firmy po końcu umowy. */
export const DATA_REQUEST_KINDS = ["PERSON_ANONYMIZATION", "ORGANIZATION_DELETION"] as const;
export const DataRequestKind = z.enum(DATA_REQUEST_KINDS);
export type DataRequestKind = z.infer<typeof DataRequestKind>;

export const DataRequestStatus = z.enum(["PENDING", "COMPLETED"]);
export type DataRequestStatus = z.infer<typeof DataRequestStatus>;

/**
 * Dlaczego produkt zostawił część danych osoby mimo zlecenia. Stała lista zamiast tekstu, żeby dane osobowe nie
 * trafiły do opisu: akta pracownicze, ewidencja czasu pracy, dokumenty księgowe.
 */
export const DATA_RETENTION_REASONS = ["EMPLOYEE_FILES", "WORKING_TIME_RECORDS", "ACCOUNTING_DOCUMENTS"] as const;
export const DataRetentionReason = z.enum(DATA_RETENTION_REASONS);
export type DataRetentionReason = z.infer<typeof DataRetentionReason>;

export const DataRetention = z
  .object({
    reason: DataRetentionReason,
    until: z.iso.date().describe("Ostatni dzień przechowywania (RRRR-MM-DD). Potem produkt sam usuwa te dane."),
  })
  .strict();
export type DataRetention = z.infer<typeof DataRetention>;

/** Część zlecenia wykonywana przez jeden produkt. */
export const DataRequestProduct = z.object({
  product: productNameSchema,
  name: z.string(),
  status: DataRequestStatus,
  completedAt: z.iso.datetime().nullable(),
  /** Dane zostawione z mocy prawa; `null`, gdy produkt niczego nie zatrzymał albo jeszcze nie skończył. */
  retention: DataRetention.nullable(),
});
export type DataRequestProduct = z.infer<typeof DataRequestProduct>;

export const DataRequest = z.object({
  id: z.uuid(),
  kind: DataRequestKind,
  /** `COMPLETED`, gdy skończyły wszystkie produkty. Core robi swoją część od razu przy zleceniu. */
  status: DataRequestStatus,
  employeeId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
  products: z.array(DataRequestProduct),
});
export type DataRequest = z.infer<typeof DataRequest>;

/** „Usuń dane osoby” (`POST /core/v1/employees/{employeeId}/anonymize`). Tego nie da się cofnąć. */
export const AnonymizeEmployee = z
  .object({
    confirmName: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe("Imię i nazwisko osoby wpisane przez zlecającego (wielkość liter i odstępy bez znaczenia)."),
  })
  .strict();
export type AnonymizeEmployee = z.infer<typeof AnonymizeEmployee>;

export const ListDataRequestsFilter = z.object({ employeeId: z.uuid().optional() });
export type ListDataRequestsFilter = z.infer<typeof ListDataRequestsFilter>;

/**
 * Potwierdzenie produktu: wszystko usunięte (`null`) albo część zatrzymana z mocy prawa. Przy usunięciu firmy zawsze
 * `null`, bo obowiązek przechowywania ma firma, a ona dostała eksport.
 */
export const CompleteDataRequest = z.object({ retention: DataRetention.nullable() }).strict();
export type CompleteDataRequest = z.infer<typeof CompleteDataRequest>;

/** Zlecenie usunięcia danych firmy zarezerwowane dla produktu do `leaseUntil` (ADR-0120). */
export const ClaimedDataDeletion = z.object({
  organizationId: z.uuid(),
  requestId: z.uuid(),
  attempt: z.number().int().positive(),
  leaseUntil: z.iso.datetime(),
});
export type ClaimedDataDeletion = z.infer<typeof ClaimedDataDeletion>;

export const ClaimDataDeletionResult = ClaimedDataDeletion.nullable();
export type ClaimDataDeletionResult = z.infer<typeof ClaimDataDeletionResult>;
