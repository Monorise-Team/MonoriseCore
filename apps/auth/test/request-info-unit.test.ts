import { describe, expect, it } from "vitest";
import { requestInfo } from "@/server/request-info";

const LOAD_BALANCER = ["10.0.0.0/20"];
const address = (forwarded: string, trusted = LOAD_BALANCER) =>
  requestInfo(new Headers({ "x-forwarded-for": forwarded }), trusted).ipAddress;

describe("requestInfo", () => {
  it("bierze adres dopisany przez load balancer, a nie wpisany przez osobę", () => {
    expect(address("203.0.113.7")).toBe("203.0.113.7");
    expect(address("198.51.100.1, 203.0.113.7")).toBe("203.0.113.7");
    expect(address("198.51.100.1, 203.0.113.7, 10.0.1.5")).toBe("203.0.113.7");
    expect(address("nie-adres, 203.0.113.7")).toBe("203.0.113.7");
  });

  it("zapisuje pełny adres IPv6", () => {
    expect(address("2001:db8:1:2:3:4:5:6")).toBe("2001:0db8:0001:0002:0003:0004:0005:0006");
  });

  it("bez zaufanej sieci nie wybiera żadnego adresu z listy ani z x-real-ip", () => {
    // Poza produkcją biblioteka podaje wtedy adres lokalny
    expect(address("198.51.100.1, 203.0.113.7", [])).toBe("127.0.0.1");
    expect(requestInfo(new Headers({ "x-real-ip": "198.51.100.1" }), LOAD_BALANCER).ipAddress).toBe("127.0.0.1");
    expect(requestInfo(undefined)).toEqual({ ipAddress: null, userAgent: null });
  });
});
