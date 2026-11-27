"use client";
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { isUnauthenticated } from "./api";
import { useApi } from "./api-context";

/** Only app paths are accepted as the return target after sign-in (no open redirect). */
export function safeNext(next: string | null): string {
  return next && /^\/mail\/[a-z]+$/.test(next) ? next : "/mail/inbox";
}

/** Sends a signed-out visitor to /sign-in; returns true while that is happening or not yet known. */
export function useRequireSession(): boolean {
  const api = useApi();
  const router = useRouter();
  const path = usePathname();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me() });
  const signedOut = isUnauthenticated(me.error);
  useEffect(() => {
    if (signedOut) router.replace(`/sign-in?next=${encodeURIComponent(path)}`);
  }, [signedOut, router, path]);
  return signedOut;
}
