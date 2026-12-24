import type { PrismaClient } from "@core/db";
import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";

const refuse = async () => {
  throw new Error("Próba bez tokenów");
};

async function clientAddress(trustedProxies: string[] | undefined, remoteAddress: string, forwarded: string) {
  const app = buildServer({ db: {} as PrismaClient, verifyToken: refuse, verifyMachineToken: refuse, trustedProxies });
  let address: string | undefined;
  app.addHook("onRequest", async (request) => {
    address = request.ip;
  });
  await app.inject({ url: "/core/v1/health", remoteAddress, headers: { "x-forwarded-for": forwarded } });
  await app.close();
  return address;
}

describe("adres osoby w dzienniku Core API", () => {
  it("za load balancerem bierze adres dopisany przez niego, a nie wpisany przez klienta", async () => {
    expect(await clientAddress(["10.0.0.0/20"], "10.0.1.5", "198.51.100.1, 203.0.113.7")).toBe("203.0.113.7");
  });

  it("nie wierzy nagłówkowi od nikogo innego", async () => {
    expect(await clientAddress(["10.0.0.0/20"], "192.0.2.9", "198.51.100.1")).toBe("192.0.2.9");
    expect(await clientAddress(undefined, "10.0.1.5", "198.51.100.1")).toBe("10.0.1.5");
  });
});
