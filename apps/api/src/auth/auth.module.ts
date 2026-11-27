import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthGuard } from "./auth.guard.js";
import { noPrincipal, PRINCIPAL_SOURCE } from "./principal.js";

@Module({
  providers: [
    { provide: PRINCIPAL_SOURCE, useValue: noPrincipal },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AuthModule {}
