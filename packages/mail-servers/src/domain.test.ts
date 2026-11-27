import { describe, expect, it } from "vitest";
import { parseServersCommand } from "./cli-args.js";
import { domainOfAddress, normalizeAddress, normalizeHost } from "./domain.js";
import { classify } from "./probe.js";
import { orderedMxHosts, systemMxLookup } from "./resolve.js";

describe("domainOfAddress", () => {
  it("lower-cases, converts IDN to punycode, drops a trailing dot, uses the last @", () => {
    expect(domainOfAddress("Ana@Example.COM")).toBe("example.com");
    expect(domainOfAddress("a@šola.si")).toBe("xn--ola-zza.si");
    expect(domainOfAddress("a@example.com.")).toBe("example.com");
    expect(domainOfAddress('"a@b"@example.com')).toBe("example.com");
  });

  it("rejects what is not an address domain", () => {
    for (const bad of ["", "a", "@example.com", "a@", "a@localhost", "a@-x.com", "a@x-.com", "a@ex ample.com", "a@exa_mple.com", "a@1.2.3.4]", `a@${"x".repeat(64)}.com`, `${"a".repeat(310)}@example.com`]) {
      expect(domainOfAddress(bad), bad).toBeNull();
    }
    expect(domainOfAddress(`a@${"x".repeat(63)}.com`)).toBe(`${"x".repeat(63)}.com`);
  });

  it("rejects input that normalization would silently rewrite, and IP literals", () => {
    for (const bad of ["a@exa\u200bmple.com", "a@ex\u00adample.com", "a@example\u3002com", "a@example.\uff23\uff2f\uff2d", "a@1.2.3.4", "a@0x7f.1", "a@10.0.0.1."]) {
      expect(domainOfAddress(bad), JSON.stringify(bad)).toBeNull();
    }
    // NFC-equivalent input is fine: "s" + combining caron is "š".
    expect(domainOfAddress("a@s\u030cola.si")).toBe("xn--ola-zza.si");
  });

  it("normalizeAddress keeps the local part, returns one canonical string, applies RFC 5321 limits", () => {
    expect(normalizeAddress(" Ana.Novak@Example.COM ")).toEqual({ local: "Ana.Novak", domain: "example.com", address: "Ana.Novak@example.com" });
    expect(normalizeAddress(`${"l".repeat(64)}@example.com`)).not.toBeNull();
    expect(normalizeAddress(`${"l".repeat(65)}@example.com`)).toBeNull();
    expect(normalizeAddress("a b@example.com")).toBeNull();
    const domain = `${"d".repeat(63)}.${"d".repeat(63)}.${"d".repeat(63)}.si`; // 195
    const at254 = `${"l".repeat(59)}@${domain}`;
    expect(at254).toHaveLength(254);
    expect(normalizeAddress(at254)?.address).toBe(at254);
    expect(normalizeAddress(`l${at254}`)).toBeNull();
  });

  it("normalizeHost bounds: 253 characters accepted, 254 rejected", () => {
    const label = "a".repeat(63);
    const host253 = [label, label, label, label.slice(0, 58), "si"].join(".");
    expect(host253).toHaveLength(253);
    expect(normalizeHost(host253)).toBe(host253);
    expect(normalizeHost(`a${host253}`)).toBeNull();
  });
});

describe("orderedMxHosts", () => {
  it("sorts by priority then name, normalizes, drops the null MX and duplicates", () => {
    expect(
      orderedMxHosts([
        { exchange: "B.example.net", priority: 20 },
        { exchange: "a.example.net.", priority: 20 },
        { exchange: "Mail.Example.net", priority: 10 },
        { exchange: ".", priority: 0 },
        { exchange: "mail.example.net", priority: 30 },
      ]),
    ).toEqual(["mail.example.net", "a.example.net", "b.example.net"]);
    expect(orderedMxHosts([])).toEqual([]);
  });
});

describe("systemMxLookup", () => {
  const failing = (code: string) => systemMxLookup({ resolveMx: () => Promise.reject(Object.assign(new Error("dns"), { code })) });
  it("NODATA and NXDOMAIN mean no MX; every other failure throws", async () => {
    expect(await failing("ENODATA")("example.com")).toEqual([]);
    expect(await failing("ENOTFOUND")("example.com")).toEqual([]);
    for (const code of ["ESERVFAIL", "ETIMEOUT", "ECONNREFUSED", "EREFUSED"]) {
      await expect(failing(code)("example.com"), code).rejects.toMatchObject({ code });
    }
    const records = [{ exchange: "mx.example.com", priority: 10 }];
    expect(await systemMxLookup({ resolveMx: async () => records })("example.com")).toBe(records);
  });
});

describe("probe error classes", () => {
  it("maps Node, imapflow and nodemailer codes", () => {
    expect(classify({ code: "ESOCKET", originalCode: "DEPTH_ZERO_SELF_SIGNED_CERT" })).toEqual({ kind: "tls", code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    expect(classify({ code: "ERR_TLS_CERT_ALTNAME_INVALID" })).toEqual({ kind: "tls", code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    expect(classify({ code: "ETLS" })).toEqual({ kind: "tls", code: "ETLS" });
    expect(classify({ code: "ESOCKET", originalCode: "ECONNREFUSED" })).toEqual({ kind: "network", code: "ECONNREFUSED" });
    expect(classify({ code: "CONNECT_TIMEOUT" })).toEqual({ kind: "network", code: "CONNECT_TIMEOUT" });
    expect(classify({ code: "EPROTOCOL" })).toEqual({ kind: "protocol", code: "EPROTOCOL" });
    expect(classify(Object.assign(new Error("x"), { tlsFailed: true }))).toEqual({ kind: "tls", code: "STARTTLS_UNAVAILABLE" });
    expect(classify(new Error("x"))).toEqual({ kind: "protocol", code: "UNKNOWN" });
  });
});

describe("dt-servers arguments", () => {
  it("parses list, resolve and probe; rejects everything else", () => {
    expect(parseServersCommand(["list"])).toEqual({ cmd: "list" });
    expect(parseServersCommand(["resolve", "example.com"])).toEqual({ cmd: "resolve", domain: "example.com" });
    expect(parseServersCommand(["probe", "mail.datavallis.com"])).toEqual({ cmd: "probe", name: "mail.datavallis.com" });
    for (const bad of [[], ["list", "x"], ["resolve"], ["probe", "a", "b"], ["delete", "x"]]) expect(() => parseServersCommand(bad)).toThrow(/usage/);
  });
});
