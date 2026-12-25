import { productNameSchema } from "@monorise-team/permissions";
import { z } from "zod";

export const NOTIFICATIONS_SEND_SCOPE = "core:notifications.send";

export const NOTIFICATION_TITLE_MAX_LENGTH = 200;
export const NOTIFICATION_BODY_MAX_LENGTH = 4000;
export const NOTIFICATION_ACTION_URL_MAX_LENGTH = 2048;
export const NOTIFICATION_PUSH_BODY_MAX_LENGTH = 200;
export const NOTIFICATION_PUSH_PATH_MAX_LENGTH = 512;

export const NOTIFICATION_MAIL_CHANNELS = ["login", "notifications"] as const;
export const NotificationMailChannel = z.enum(NOTIFICATION_MAIL_CHANNELS);
export type NotificationMailChannel = z.infer<typeof NotificationMailChannel>;

export const NOTIFICATION_CHANNELS = ["EMAIL", "PUSH"] as const;
export const NotificationChannel = z.enum(NOTIFICATION_CHANNELS);
export type NotificationChannel = z.infer<typeof NotificationChannel>;

export const NOTIFICATION_STATUSES = ["QUEUED", "SENT", "SKIPPED", "FAILED"] as const;
export const NotificationStatus = z.enum(NOTIFICATION_STATUSES);
export type NotificationStatus = z.infer<typeof NotificationStatus>;

export const NOTIFICATION_SKIP_REASONS = ["PREFERENCE_OFF", "NO_ACCESS"] as const;
export const NotificationSkipReason = z.enum(NOTIFICATION_SKIP_REASONS);
export type NotificationSkipReason = z.infer<typeof NotificationSkipReason>;

/**
 * Stały katalog kategorii powiadomień platformy Monorise (ADR-0048).
 * Kategorie kanału `login` (`security`, `account`) są obowiązkowe (nie można ich wyłączyć)
 * i produkty nie mogą ich zlecać. `billing` wysyła Core: o miejscu na pliki do Ownera i osób zarządzających firmą
 * (ADR-0121), o nowej fakturze do osób z `core.billing.read` (ADR-0127); wyłączyć może ją każda z nich poza Ownerem.
 * Kategorie produktów korzystają z kanału `notifications`
 * i są domyślnie włączone (brak wiersza w `notification_preferences` oznacza `enabled = true`).
 * `push: true` ma kategoria, którą aplikacja wysyła też na telefon (ADR-0124); e-mail i telefon wyłącza się osobno.
 */
export const NOTIFICATION_CATEGORIES = [
  {
    key: "security",
    product: null,
    channel: "login",
    optional: false,
    push: false,
    name: "Bezpieczeństwo",
    description: "Wiadomości dotyczące bezpieczeństwa konta, logowania i zmiany hasła.",
  },
  {
    key: "account",
    product: null,
    channel: "login",
    optional: false,
    push: false,
    name: "Konto i firma",
    description: "Zaproszenia do firmy oraz ważne informacje o stanie konta.",
  },
  {
    key: "billing",
    product: null,
    channel: "notifications",
    optional: true,
    push: false,
    name: "Limity i rozliczenia",
    description: "Nowe faktury za Monorise i ostrzeżenia, gdy firmie kończy się miejsce na pliki.",
  },
  {
    key: "timotime.reminders",
    product: "timotime",
    channel: "notifications",
    optional: true,
    push: false,
    name: "Przypomnienia TimoTime",
    description: "Przypomnienia o uzupełnianiu i zatwierdzaniu czasu pracy w TimoTime.",
  },
  {
    key: "timotime.reports",
    product: "timotime",
    channel: "notifications",
    optional: true,
    push: false,
    name: "Raporty TimoTime",
    description: "Link do raportu obecności i czasu na zadaniach, gdy włączysz jego wysyłkę w TimoTime.",
  },
  {
    key: "kivotasks.assignments",
    product: "kivotasks",
    channel: "notifications",
    optional: true,
    push: true,
    name: "Przypisane zadania KivoTasks",
    description: "Powiadomienia o przypisaniu do zadań w KivoTasks.",
  },
  {
    key: "kivotasks.mentions",
    product: "kivotasks",
    channel: "notifications",
    optional: true,
    push: true,
    name: "Wzmianki w KivoTasks",
    description: "Powiadomienia, gdy ktoś wspomni o Tobie (@) w komentarzu do zadania w KivoTasks.",
  },
  {
    key: "kivotasks.comments",
    product: "kivotasks",
    channel: "notifications",
    optional: true,
    push: true,
    name: "Komentarze w obserwowanych zadaniach KivoTasks",
    description: "Nowe komentarze w zadaniach KivoTasks, które obserwujesz.",
  },
  {
    key: "kivotasks.deadlines",
    product: "kivotasks",
    channel: "notifications",
    optional: true,
    push: true,
    name: "Terminy zadań KivoTasks",
    description:
      "Przypomnienie w dzień roboczy przed terminem Twojego zadania i informacja, gdy termin minął, a zadanie jest otwarte.",
  },
  {
    key: "kivotasks.sla",
    product: "kivotasks",
    channel: "notifications",
    optional: true,
    push: true,
    name: "Terminy reakcji SLA KivoTasks",
    description: "Ostrzeżenia, gdy Twoje zadanie zbliża się do terminu reakcji SLA albo go przekroczyło.",
  },
  {
    key: "avenmail.alerts",
    product: "avenmail",
    channel: "notifications",
    optional: true,
    push: false,
    name: "Problemy ze skrzynką AvenMail",
    description: "Powiadomienia, gdy AvenMail traci połączenie z Twoją skrzynką, na przykład po zmianie hasła.",
  },
  {
    key: "hirahr.leave",
    product: "hirahr",
    channel: "notifications",
    optional: true,
    push: false,
    name: "Urlopy HiraHR",
    description:
      "Wnioski urlopowe do akceptacji, decyzje w sprawie Twoich wniosków oraz wpisy i wycofania nieobecności.",
  },
  {
    key: "fynrafinance.expenses",
    product: "fynrafinance",
    channel: "notifications",
    optional: true,
    push: false,
    name: "Wydatki FynraFinance",
    description: "Wydatki do akceptacji oraz decyzje w sprawie Twoich wydatków (akceptacja, odrzucenie z powodem).",
  },
  {
    key: "fynrafinance.budgets",
    product: "fynrafinance",
    channel: "notifications",
    optional: true,
    push: false,
    name: "Budżety FynraFinance",
    description:
      "Ostrzeżenia, gdy budżet Twojej jednostki albo budżet ustawiony przez Ciebie jest wykorzystany w 80% i 100%.",
  },
] as const;

export type NotificationCategoryDefinition = (typeof NOTIFICATION_CATEGORIES)[number];
export type NotificationCategoryKey = NotificationCategoryDefinition["key"];

export const NOTIFICATION_CATEGORY_KEYS = [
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
] as const satisfies readonly NotificationCategoryKey[];

export const NotificationCategoryKey = z.enum(NOTIFICATION_CATEGORY_KEYS);

const NOTIFICATION_CATEGORY_BY_KEY = new Map<string, NotificationCategoryDefinition>(
  NOTIFICATION_CATEGORIES.map((category) => [category.key, category]),
);

/** Zwraca definicję kategorii powiadomień po kluczu albo `undefined`, gdy kategoria nie istnieje. */
export function getNotificationCategory(key: string): NotificationCategoryDefinition | undefined {
  return NOTIFICATION_CATEGORY_BY_KEY.get(key);
}

/** Zwraca `true`, gdy surowy URL zawiera białe znaki, znaki sterujące (w tym NUL) lub ukośnik odwrotny (`\`). */
export function hasUnsafeUrlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c || /\s/.test(value[i]!)) {
      return true;
    }
  }
  return false;
}

const RawUrlFormat = z.url("Podaj poprawny adres URL");

/**
 * Krótkie powiadomienie na telefon (ADR-0124). Widać je na zablokowanym ekranie, więc `body` nie zawiera nazwisk,
 * tytułów ani treści komentarzy, np. „Nowe zadanie dla Ciebie: MAG-12”. `path` to miejsce w aplikacji na telefon.
 */
export const NotificationPush = z
  .object({
    body: z
      .string()
      .trim()
      .min(1, "Treść push nie może być pusta")
      .max(
        NOTIFICATION_PUSH_BODY_MAX_LENGTH,
        `Treść push może mieć co najwyżej ${NOTIFICATION_PUSH_BODY_MAX_LENGTH} znaków`,
      )
      .regex(/^[^\r\n]+$/, "Treść push nie może zawierać znaków nowej linii"),
    path: z
      .string()
      .max(
        NOTIFICATION_PUSH_PATH_MAX_LENGTH,
        `Ścieżka push może mieć co najwyżej ${NOTIFICATION_PUSH_PATH_MAX_LENGTH} znaków`,
      )
      .regex(/^\/(?!\/)/, "Ścieżka push musi zaczynać się od jednego ukośnika, np. /issues/MAG-12")
      .refine((value) => !hasUnsafeUrlChars(value), {
        message: "Ścieżka push nie może zawierać białych znaków, znaków sterujących ani ukośników odwrotnych",
      }),
  })
  .strict();
export type NotificationPush = z.infer<typeof NotificationPush>;

/** Żądanie zlecenia powiadomienia przez serwer produktu (`POST /core/v1/organizations/{organizationId}/notifications`). */
export const CreateNotification = z
  .object({
    recipientAccountId: z.uuid(),
    category: NotificationCategoryKey,
    title: z
      .string()
      .trim()
      .min(1, "Tytuł powiadomienia nie może być pusty")
      .max(
        NOTIFICATION_TITLE_MAX_LENGTH,
        `Tytuł powiadomienia może mieć co najwyżej ${NOTIFICATION_TITLE_MAX_LENGTH} znaków`,
      )
      .regex(/^[^\r\n]+$/, "Tytuł powiadomienia nie może zawierać znaków nowej linii"),
    body: z
      .string()
      .trim()
      .min(1, "Treść powiadomienia nie może być pusta")
      .max(
        NOTIFICATION_BODY_MAX_LENGTH,
        `Treść powiadomienia może mieć co najwyżej ${NOTIFICATION_BODY_MAX_LENGTH} znaków`,
      ),
    actionUrl: z
      .string()
      .max(
        NOTIFICATION_ACTION_URL_MAX_LENGTH,
        `Adres actionUrl może mieć co najwyżej ${NOTIFICATION_ACTION_URL_MAX_LENGTH} znaków`,
      )
      .refine((value) => !hasUnsafeUrlChars(value), {
        message: "Adres actionUrl nie może zawierać białych znaków, znaków sterujących ani ukośników odwrotnych",
      })
      .refine((value) => RawUrlFormat.safeParse(value).success, {
        message: "Podaj poprawny adres URL",
      })
      .meta({ format: "uri" })
      .nullable()
      .optional(),
    /** Bez tego pola powiadomienie idzie tylko e-mailem. */
    push: NotificationPush.optional(),
  })
  .strict();
export type CreateNotification = z.infer<typeof CreateNotification>;

/**
 * Odpowiedź na zlecenie powiadomienia (`202 Accepted`): e-mail zakolejkowany (`QUEUED`) albo pominięty (`SKIPPED`).
 * Pominięty e-mail nie wyklucza push, bo telefon ma osobne ustawienie.
 */
export const NotificationResult = z.object({
  id: z.uuid(),
  status: NotificationStatus,
  skipReason: NotificationSkipReason.nullable(),
});
export type NotificationResult = z.infer<typeof NotificationResult>;

/** Pozycja listy ustawień powiadomień zalogowanego konta (`GET /core/v1/me/notification-preferences`). */
export const NotificationPreference = z.object({
  category: NotificationCategoryKey,
  product: productNameSchema.nullable(),
  channel: NotificationMailChannel,
  optional: z.boolean(),
  name: z.string(),
  description: z.string(),
  /** E-mail. */
  enabled: z.boolean(),
  /** Telefon; `null`, gdy kategoria nie ma powiadomień push. */
  pushEnabled: z.boolean().nullable(),
});
export type NotificationPreference = z.infer<typeof NotificationPreference>;

/**
 * Zmiana ustawienia wybranej kategorii powiadomień (`PUT /core/v1/me/notification-preferences/{category}`):
 * `enabled` dla e-maila, `pushEnabled` dla telefonu, co najmniej jedno z nich.
 */
export const UpdateNotificationPreference = z
  .object({
    enabled: z.boolean().optional(),
    pushEnabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.enabled !== undefined || value.pushEnabled !== undefined, {
    message: "Podaj enabled albo pushEnabled",
  });
export type UpdateNotificationPreference = z.infer<typeof UpdateNotificationPreference>;

/** Wynik jednoklikowego wypisania z powiadomień (RFC 8058, `POST /core/v1/notifications/unsubscribe/{token}`). */
export const UnsubscribeNotificationResult = z.object({
  category: NotificationCategoryKey,
  enabled: z.literal(false),
});
export type UnsubscribeNotificationResult = z.infer<typeof UnsubscribeNotificationResult>;
