import { VaultConfigError } from "./keyring.js";

export function parseVaultCommand(args: string[]): "status" | "rotate" {
  if (args.length === 1 && (args[0] === "status" || args[0] === "rotate")) return args[0];
  throw new VaultConfigError("usage: dt-vault status | rotate");
}
