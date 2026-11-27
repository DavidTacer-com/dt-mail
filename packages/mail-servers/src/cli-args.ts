export type ServersCommand = { cmd: "list" } | { cmd: "resolve"; domain: string } | { cmd: "probe"; name: string };

export class UsageError extends Error {
  override name = "UsageError";
}

export function parseServersCommand(args: string[]): ServersCommand {
  const [cmd, arg, ...rest] = args;
  if (rest.length === 0) {
    if (cmd === "list" && arg === undefined) return { cmd };
    if (cmd === "resolve" && arg) return { cmd, domain: arg };
    if (cmd === "probe" && arg) return { cmd, name: arg };
  }
  throw new UsageError("usage: dt-servers list | resolve <domain> | probe <profile name>");
}
