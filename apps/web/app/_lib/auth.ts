"use client";
import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { isUnauthenticated, isView } from "./api";
import { useApi } from "./api-context";

/** The consent page of an AI client's authorization request (TASK-042): `r` is the opaque request id. */
const CONSENT_PATH = /^\/oauth\/consent\?r=[A-Za-z0-9_-]{43}$/;

/** Only app paths are accepted as the return target after sign-in (no open redirect). */
export function safeNext(next: string | null): string {
  if (next && CONSENT_PATH.test(next)) return next;
  const view = next?.match(/^\/mail\/([a-z]+)$/)?.[1];
  return view && isView(view) ? `/mail/${view}` : "/mail/inbox";
}

/** Sends a signed-out visitor to /sign-in. True while the session is unknown or the redirect is pending: render nothing. */
export function useRequireSession(): boolean {
  const api = useApi();
  const router = useRouter();
  const path = usePathname();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  const signedOut = isUnauthenticated(me.error);
  useEffect(() => {
    if (signedOut) router.replace(`/sign-in?next=${encodeURIComponent(path)}`);
  }, [signedOut, router, path]);
  // Only the first answer is waited for: a later refetch of an errored /me resets it to pending (TanStack Query v5),
  // and hiding the shell again would unmount and remount it in a loop.
  const answered = useRef(false);
  if (!me.isPending) answered.current = true;
  return signedOut || !answered.current;
}
