import { describe, expect, it } from "vitest";
import { classifyConnectError, isRefusedPassword } from "./connect.js";

describe("classifyConnectError", () => {
  it("auth failure", () => {
    expect(classifyConnectError({ authenticationFailed: true, serverResponseCode: "AUTHENTICATIONFAILED" })).toMatchObject({
      kind: "auth",
      code: "AUTHENTICATIONFAILED",
    });
  });
  it("network failure keeps the errno code", () => {
    const e = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" });
    expect(classifyConnectError(e)).toMatchObject({ kind: "network", code: "ECONNREFUSED" });
  });
  it.each(["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "NoConnection", "ETIMEOUT", "EHOSTUNREACH"])("%s is a network failure", (code) => {
    expect(classifyConnectError({ code })).toMatchObject({ kind: "network", code });
  });
  it.each(["DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_SSL_WRONG_VERSION_NUMBER", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED"])(
    "%s is a TLS failure",
    (code) => {
      expect(classifyConnectError({ code })).toMatchObject({ kind: "tls", code });
    },
  );
  it("keeps no cause, so server text cannot reach a logger through it", () => {
    const e = classifyConnectError({ authenticationFailed: true, response: "2 NO [AUTHENTICATIONFAILED] user@x.test" });
    expect(e.cause).toBeUndefined();
    expect(JSON.stringify({ ...e, message: e.message })).not.toContain("user@x.test");
  });
  it("anything else is a protocol failure; the message never carries server text", () => {
    const e = classifyConnectError(new Error("* BYE secret-user@example.test is over quota"));
    expect(e).toMatchObject({ kind: "protocol", code: undefined });
    expect(e.message).toBe("IMAP connection failed (protocol)");
  });
});

describe("isRefusedPassword (TASK-012-2)", () => {
  it("only a wrong password pauses a mailbox; limits and outages do not", () => {
    const auth = (code?: string) => classifyConnectError({ authenticationFailed: true, ...(code ? { serverResponseCode: code } : {}) });
    expect(isRefusedPassword(auth("AUTHENTICATIONFAILED"))).toBe(true);
    expect(isRefusedPassword(auth("AUTHORIZATIONFAILED"))).toBe(true);
    expect(isRefusedPassword(auth())).toBe(true);
    for (const code of ["UNAVAILABLE", "LIMIT", "INUSE", "ALERT"]) expect(isRefusedPassword(auth(code)), code).toBe(false);
    expect(isRefusedPassword(classifyConnectError({ code: "ECONNREFUSED" }))).toBe(false);
    expect(isRefusedPassword(new Error("x"))).toBe(false);
  });
});
