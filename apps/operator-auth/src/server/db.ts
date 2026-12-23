import "server-only";
import { createOperatorDb } from "@core/operator-db";
import type { PrismaClient } from "@core/operator-db";
import { config } from "./config";

const globalForDb = globalThis as unknown as { operatorDb?: PrismaClient };

/** Jedno połączenie na proces (także po przeładowaniu modułów w trybie deweloperskim). Rola operators_app. */
export const db: PrismaClient = (globalForDb.operatorDb ??= createOperatorDb(config.databaseUrl));
