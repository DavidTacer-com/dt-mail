import { loadKeyRing, Vault } from "@dt-mail/vault";

/** Injection token of the lazily loaded vault: a missing key file fails sign-in (503), not the whole api. */
export const VAULT = Symbol("VAULT");
export interface VaultRef {
  get(): Vault;
}

export function lazyVault(env: NodeJS.ProcessEnv = process.env): VaultRef {
  let vault: Vault | undefined;
  return {
    get() {
      vault ??= new Vault(loadKeyRing(env));
      return vault;
    },
  };
}
