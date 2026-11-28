import { createParamDecorator, type ExecutionContext, SetMetadata } from "@nestjs/common";
import type { HttpRequest } from "../common/http.js";

/** The authenticated caller, resolved from a session cookie (TASK-007) or later an access token (TASK-007-2). */
export interface Principal {
  tenantId: string;
  userId: string;
  /** The session the request used. */
  sessionId?: string;
  /** Its device (sign-out and the device list use it). */
  deviceId?: string;
  /** How the request authenticated: `cookie` (CSRF applies) or `bearer` (native access token). */
  via?: "cookie" | "bearer";
}

/** Resolves the principal of a request, or null when it carries no valid credentials. */
export type PrincipalSource = (req: HttpRequest) => Promise<Principal | null>;

/** Injection token of the principal source. Tests replace it with a fixture source. */
export const PRINCIPAL_SOURCE = Symbol("PRINCIPAL_SOURCE");

/** Authenticates nobody (tests that need every protected request to be 401). */
export const noPrincipal: PrincipalSource = () => Promise.resolve(null);

const KEY = Symbol("principal");
type WithPrincipal = HttpRequest & { [KEY]?: Principal };

export function setPrincipal(req: HttpRequest, principal: Principal): void {
  (req as WithPrincipal)[KEY] = principal;
}

/** The principal the AuthGuard attached; undefined on public routes. */
export function principalOf(req: HttpRequest): Principal | undefined {
  return (req as WithPrincipal)[KEY];
}

/** Handler parameter: the authenticated principal (only on routes behind the AuthGuard, i.e. not @Public()). */
export const CurrentPrincipal = createParamDecorator((_data: unknown, ctx: ExecutionContext): Principal => {
  const principal = principalOf(ctx.switchToHttp().getRequest<HttpRequest>());
  if (!principal) throw new Error("CurrentPrincipal used on a route without an authenticated principal");
  return principal;
});

export const IS_PUBLIC = "dtmail:isPublic";
/** Opts a controller or handler out of the global AuthGuard. Every other route requires a principal. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
