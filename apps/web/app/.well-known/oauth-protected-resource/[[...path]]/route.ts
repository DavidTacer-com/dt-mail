import { protectedResource } from "../../../_lib/oauth/well-known";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ path?: string[] }> }): Promise<Response> {
  return protectedResource(req, (await ctx.params).path);
}
