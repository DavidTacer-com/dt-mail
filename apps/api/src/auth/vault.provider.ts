import { Global, Module } from "@nestjs/common";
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

/**
 * One vault per process (sign-in and capability URLs share it). A failed load is not cached: a key file added later
 * works without a restart.
 */
@Global()
@Module({ providers: [{ provide: VAULT, useFactory: () => lazyVault() }], exports: [VAULT] })
export class VaultModule {}
