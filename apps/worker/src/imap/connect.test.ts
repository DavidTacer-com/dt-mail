import { describe, expect, it } from "vitest";
import { classifyConnectError } from "./connect.js";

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
  it("anything else is a protocol failure; the message never carries server text", () => {
    const e = classifyConnectError(new Error("* BYE secret-user@example.test is over quota"));
    expect(e).toMatchObject({ kind: "protocol", code: undefined });
    expect(e.message).toBe("IMAP connection failed (protocol)");
  });
});
