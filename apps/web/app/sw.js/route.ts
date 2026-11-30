import { serviceWorkerSource } from "../_lib/sw/script";

// Built once per `next build`: the version is the build's (next.config.ts), so each deploy ships a new worker.
export const dynamic = "force-static";

export function GET(): Response {
  return new Response(serviceWorkerSource(process.env.NEXT_PUBLIC_DT_BUILD ?? "dev"), {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      // Always revalidated: an update check must see a new deploy at once (the browser caps this at 24 h anyway).
      "Cache-Control": "no-cache",
      "Service-Worker-Allowed": "/",
    },
  });
}
