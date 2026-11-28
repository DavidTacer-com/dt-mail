import type { ImapFlow } from "imapflow";
import { describe, expect, it } from "vitest";
import { recordWriteTargets } from "./targets.js";

// A fake client: each method answers what the test says, so success, refusal (false) and throw are all exercised.
function fakeClient(answer: (cmd: string) => unknown) {
  const calls: string[] = [];
  const client = {
    async append(path: string) {
      calls.push(`append ${path}`);
      return answer("append");
    },
    async messageMove(_range: string, to: string) {
      calls.push(`move ${to}`);
      return answer("move");
    },
    async messageCopy(_range: string, to: string) {
      calls.push(`copy ${to}`);
      return answer("copy");
    },
    async messageDelete() {
      calls.push("delete");
      return answer("delete");
    },
    async mailboxCreate(path: string) {
      calls.push(`create ${path}`);
      return answer("create");
    },
    mailbox: { path: "Drafts" } as { path: string } | false,
  };
  return { client: client as unknown as ImapFlow, calls };
}

describe("recordWriteTargets", () => {
  it("records the folders of successful APPEND, MOVE and COPY, once each, and still calls the real method", async () => {
    const { client, calls } = fakeClient((cmd) => (cmd === "append" ? { uid: 4 } : cmd === "delete" ? true : { uidMap: new Map([[1, 9]]) }));
    const targets = recordWriteTargets(client);
    expect(await client.append("Sent", "raw", ["\\Seen"])).toEqual({ uid: 4 });
    await client.append("Sent", "raw");
    await client.messageMove("1", "Archive", { uid: true });
    await client.messageCopy("2", "Trash", { uid: true });
    await client.messageDelete("3", { uid: true }); // the selected folder: Drafts
    expect([...targets.paths].sort()).toEqual(["Archive", "Drafts", "Sent", "Trash"]);
    expect(calls).toEqual(["append Sent", "append Sent", "move Archive", "copy Trash", "delete"]);
    expect(targets.created.size).toBe(0);
  });

  it("records a folder as created only when CREATE made it (not ALREADYEXISTS)", async () => {
    const made = fakeClient(() => ({ path: "Drafts", created: true }));
    const t1 = recordWriteTargets(made.client);
    await made.client.mailboxCreate("Drafts");
    expect([...t1.created]).toEqual(["Drafts"]);
    const existed = fakeClient(() => ({ path: "Drafts", created: false }));
    const t2 = recordWriteTargets(existed.client);
    await existed.client.mailboxCreate("Drafts");
    expect(t2.created.size).toBe(0);
  });

  it("records nothing for a refused command or a throw, and nothing for a path given as an array", async () => {
    const refused = fakeClient(() => false);
    const t1 = recordWriteTargets(refused.client);
    expect(await refused.client.append("Sent", "raw")).toBe(false);
    expect(await refused.client.messageMove("1", "Archive", { uid: true })).toBe(false);
    expect(await refused.client.messageCopy("1", "Archive", { uid: true })).toBe(false);
    expect(await refused.client.messageDelete("1", { uid: true })).toBe(false);
    expect(t1.paths.size).toBe(0);

    const throwing = fakeClient(() => {
      throw new Error("connection closed");
    });
    const t2 = recordWriteTargets(throwing.client);
    await expect(throwing.client.append("Sent", "raw")).rejects.toThrow("connection closed");
    expect(t2.paths.size).toBe(0);

    const ok = fakeClient(() => ({ uid: 1 }));
    const t3 = recordWriteTargets(ok.client);
    await ok.client.append(["Parent", "Child"], "raw");
    expect(t3.paths.size).toBe(0);
  });
});
