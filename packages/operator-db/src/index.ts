import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export * from "./generated/prisma/enums.js";
export { Prisma, PrismaClient } from "./generated/prisma/client.js";
export type * from "./generated/prisma/models.js";
export * from "./clients.js";
export * from "./events.js";
export * from "./operators.js";

/**
 * Połączenie z bazą monorise_operators. Aplikacja logowania używa roli `operators_app`, a polecenia w terminalu
 * roli `operators_owner`: tylko ona dodaje operatorów i wystawia linki.
 */
export function createOperatorDb(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
