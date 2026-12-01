import { authorizationServer } from "../../_lib/oauth/well-known";

export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  return authorizationServer(req);
}
