import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import type { Database, Kysely } from "@dt-mail/db";
import { DB } from "../db/db.module.js";
import { TenantResolver } from "../tenant/tenant.js";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { IMAP_LOGIN, imapLogin } from "./imap-login.js";
import { PRINCIPAL_SOURCE } from "./principal.js";
import { cookiePrincipalSource } from "./sessions.js";
import { defaultMxLookup, MX_LOOKUP, SignInService } from "./sign-in.service.js";
import { lazyVault, VAULT } from "./vault.provider.js";

@Module({
  controllers: [AuthController],
  providers: [
    { provide: TenantResolver, useFactory: (db: Kysely<Database>) => new TenantResolver(db), inject: [DB] },
    { provide: PRINCIPAL_SOURCE, useFactory: cookiePrincipalSource, inject: [DB, TenantResolver] },
    { provide: VAULT, useFactory: () => lazyVault() },
    { provide: IMAP_LOGIN, useValue: imapLogin },
    { provide: MX_LOOKUP, useFactory: defaultMxLookup },
    SignInService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AuthModule {}
