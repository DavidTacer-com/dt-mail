import { DbConfigError } from "./client.js";

export type Command = "latest" | "down" | "status";

const USAGE = "usage: dt-db latest | down | status";

export function parseCommand(argv: readonly string[]): Command {
  const [command, ...rest] = argv;
  if (rest.length === 0 && (command === "latest" || command === "down" || command === "status")) return command;
  throw new DbConfigError(USAGE);
}
