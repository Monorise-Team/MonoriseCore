import { describe, expect, it } from "vitest";
import { parseTrustedProxies } from "../src/network.js";

const parse = (value: string | undefined) => parseTrustedProxies("CORE_TRUSTED_PROXIES", value);

describe("parseTrustedProxies", () => {
  it("czyta adresy i sieci, a brak ustawienia oznacza brak load balancera", () => {
    expect(parse(" 10.0.0.0/20, 10.0.16.0/20 ,2001:db8::/56,10.1.2.3 ")).toEqual([
      "10.0.0.0/20",
      "10.0.16.0/20",
      "2001:db8::/56",
      "10.1.2.3",
    ]);
    expect(parse(undefined)).toEqual([]);
    expect(parse("")).toEqual([]);
  });

  it("zatrzymuje serwer przy błędnym wpisie i przy sieci obejmującej cały internet", () => {
    for (const value of ["10.0.0.0/33", "load-balancer", "10.0.0.0/20,nic", "0.0.0.0/0", "::/0"]) {
      expect(() => parse(value), value).toThrow("CORE_TRUSTED_PROXIES");
    }
  });
});
