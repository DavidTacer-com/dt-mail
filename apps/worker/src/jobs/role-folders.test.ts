import type { ImapFlow } from "imapflow";
import { describe, expect, it } from "vitest";
import { createRoleFolder, serverPath } from "./role-folders.js";

// The CREATE-SPECIAL-USE branch (RFC 6154) with a fake client: the local Dovecot does not announce it, the
// integration suite (runner/role-folders.int.test.ts) covers the plain CREATE against the real server.

/** A NO answer as imapflow's `exec` rejects it (the response code in the first section of the tagged response). */
const no = (code: string) => Object.assign(new Error("Command failed"), { responseStatus: "NO", response: { attributes: [{ section: [{ type: "ATOM", value: code }] }] } });

function fake(capabilities: string[], exec: (attrs: unknown[]) => Promise<void>) {
  const calls: { cmd: string; attrs?: unknown[] }[] = [];
  const client = {
    capabilities: new Map(capabilities.map((c) => [c, true])),
    async exec(cmd: string, attrs: unknown[]) {
      calls.push({ cmd, attrs });
      await exec(attrs);
      return { next: () => undefined };
    },
    async mailboxCreate(path: string) {
      calls.push({ cmd: "mailboxCreate", attrs: [path] });
      return { path, created: true };
    },
    async mailboxSubscribe(path: string) {
      calls.push({ cmd: "SUBSCRIBE", attrs: [path] });
      return true;
    },
  };
  return { client: client as unknown as ImapFlow, calls };
}

describe("createRoleFolder", () => {
  it("sends CREATE with USE (\\Trash) when the server has CREATE-SPECIAL-USE, and subscribes", async () => {
    const { client, calls } = fake(["CREATE-SPECIAL-USE"], async () => undefined);
    expect(await createRoleFolder(client, "Trash", "trash")).toEqual({ path: "Trash", created: true });
    expect(calls).toEqual([
      { cmd: "CREATE", attrs: [{ type: "ATOM", value: "Trash" }, [{ type: "ATOM", value: "USE" }, [{ type: "ATOM", value: "\\Trash" }]]] },
      { cmd: "SUBSCRIBE", attrs: ["Trash"] },
    ]);
  });

  it.each([
    ["archive", "\\Archive"],
    ["junk", "\\Junk"],
  ] as const)("uses the %s attribute %s", async (role, attr) => {
    const { client, calls } = fake(["CREATE-SPECIAL-USE"], async () => undefined);
    await createRoleFolder(client, "X", role);
    expect(calls[0]!.attrs![1]).toEqual([{ type: "ATOM", value: "USE" }, [{ type: "ATOM", value: attr }]]);
  });

  it("ALREADYEXISTS is success (created: false)", async () => {
    const { client, calls } = fake(["CREATE-SPECIAL-USE"], async () => Promise.reject(no("ALREADYEXISTS")));
    expect(await createRoleFolder(client, "Trash", "trash")).toEqual({ path: "Trash", created: false });
    expect(calls.map((c) => c.cmd)).toEqual(["CREATE"]);
  });

  it("USEATTR (the server does not allow that role here): a plain CREATE, the name gives the role", async () => {
    const { client, calls } = fake(["CREATE-SPECIAL-USE"], async () => Promise.reject(no("USEATTR")));
    expect(await createRoleFolder(client, "Junk", "junk")).toEqual({ path: "Junk", created: true });
    expect(calls.map((c) => c.cmd)).toEqual(["CREATE", "mailboxCreate"]);
  });

  it("any other refusal is thrown (the caller marks the folder refused)", async () => {
    const { client } = fake(["CREATE-SPECIAL-USE"], async () => Promise.reject(no("NOPERM")));
    await expect(createRoleFolder(client, "Trash", "trash")).rejects.toMatchObject({ responseStatus: "NO" });
  });

  it("without CREATE-SPECIAL-USE: imapflow's mailboxCreate only", async () => {
    const { client, calls } = fake(["SPECIAL-USE"], async () => undefined);
    expect(await createRoleFolder(client, "Trash", "trash")).toEqual({ path: "Trash", created: true });
    expect(calls.map((c) => c.cmd)).toEqual(["mailboxCreate"]);
  });
});

describe("serverPath", () => {
  it("adds the personal namespace prefix once", () => {
    expect(serverPath({ namespace: { prefix: "INBOX.", delimiter: "." } } as ImapFlow, "Trash")).toBe("INBOX.Trash");
    expect(serverPath({ namespace: { prefix: "INBOX.", delimiter: "." } } as ImapFlow, "INBOX.Trash")).toBe("INBOX.Trash");
    expect(serverPath({ namespace: { prefix: "", delimiter: "/" } } as ImapFlow, "Deleted Items")).toBe("Deleted Items");
    expect(serverPath({} as ImapFlow, "Junk")).toBe("Junk");
  });
});
