import "server-only";
import { OPERATOR_CLIENT_ID, type OperatorEventType } from "@core/operator-db";
import { db } from "./db";

export interface KeyView {
  id: string;
  name: string | null;
  createdAt: string | null;
  /** Klucz zsynchronizowany między urządzeniami (np. iCloud) albo zapisany na jednym urządzeniu. */
  synced: boolean;
}

export interface EventView {
  id: string;
  label: string;
  /** Kiedy i skąd, np. adres IP; polecenia w terminalu nie mają adresu. */
  createdAt: string;
  origin: string;
}

const EVENT_LABELS: Record<OperatorEventType, string> = {
  "operator.created": "Założono konto",
  "operator.invited": "Wystawiono link do dodania klucza",
  "operator.enabled": "Włączono konto",
  "operator.disabled": "Wyłączono konto",
  "operator.key_added": "Dodano klucz",
  "operator.key_removed": "Usunięto klucz",
  "operator.keys_reset": "Usunięto wszystkie wcześniejsze klucze",
  "operator.signed_in": "Zalogowano",
  "operator.sign_in_refused": "Odmowa logowania",
};

/** Klucze operatora i ostatnie wpisy z jego dziennika: obce logowanie widać od razu po wejściu. */
export async function getOperatorAccount(
  operatorId: string,
): Promise<{ keys: KeyView[]; events: EventView[]; adminUrl: string | null }> {
  const [passkeys, events, client] = await Promise.all([
    db.operatorPasskey.findMany({
      where: { userId: operatorId },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, createdAt: true, backedUp: true },
    }),
    db.operatorEvent.findMany({ where: { operatorId }, orderBy: { createdAt: "desc" }, take: 8 }),
    db.oAuthClient.findUnique({ where: { clientId: OPERATOR_CLIENT_ID }, select: { uri: true } }),
  ]);
  return {
    keys: passkeys.map((passkey) => ({
      id: passkey.id,
      name: passkey.name,
      createdAt: passkey.createdAt?.toISOString() ?? null,
      synced: passkey.backedUp,
    })),
    events: events.map((event) => {
      const label = EVENT_LABELS[event.type as OperatorEventType] ?? event.type;
      return {
        id: event.id,
        label: event.detail ? `${label}: ${event.detail}` : label,
        createdAt: event.createdAt.toISOString(),
        origin: event.source === "TERMINAL" ? "polecenie w terminalu" : (event.ipAddress ?? "nieznany adres"),
      };
    }),
    adminUrl: client?.uri ?? null,
  };
}
