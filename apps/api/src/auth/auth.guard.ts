import { applyDecorators, type CanActivate, type ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ApiBearerAuth, ApiCookieAuth } from "@nestjs/swagger";
import { ApiException } from "../common/errors.js";
import type { HttpRequest } from "../common/http.js";
import { IS_PUBLIC, PRINCIPAL_SOURCE, setPrincipal, type PrincipalSource } from "./principal.js";

/** Global guard: default deny. Routes need a principal unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(PRINCIPAL_SOURCE) private readonly source: PrincipalSource,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest<HttpRequest>();
    const principal = await this.source(req);
    if (!principal) throw new ApiException("unauthenticated", "Authentication required");
    setPrincipal(req, principal);
    return true;
  }
}

/** OpenAPI: the operation needs the session cookie or a bearer token (either). */
export function ApiAuth(): MethodDecorator & ClassDecorator {
  return applyDecorators(ApiCookieAuth("cookie"), ApiBearerAuth("bearer")) as MethodDecorator & ClassDecorator;
}
