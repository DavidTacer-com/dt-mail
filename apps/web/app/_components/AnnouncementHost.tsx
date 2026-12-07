"use client";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../_lib/api-context";
import { ANNOUNCEMENTS, markShownThisSession, pickAnnouncement, previewAnnouncement, wasShownThisSession, type Announcement } from "../_lib/announcements";
import { useCompose } from "../_lib/compose-store";
import { AnnouncementDialog } from "./AnnouncementDialog";

const DISMISSED_KEY = ["announcements", "dismissed"] as const;

/**
 * Shows the announcement that is due (TASK-052, ADR-073): inside its window, not closed by this user (the api knows, on
 * any device), not yet shown in this browser session, and not while a composer is open (it waits until the last one
 * closes). Mounted by the mail shell only, so never on the sign-in page. If the api cannot say what was closed, nothing is
 * shown: an announcement must never nag. Closing stores the dismissal; a failed store is not retried and not shown again
 * in this session. `?announce=<id>` previews in development builds only (`previewAnnouncement`) and stores nothing.
 */
export function AnnouncementHost() {
  const api = useApi();
  const queryClient = useQueryClient();
  const composing = useCompose((s) => s.windows.length > 0);
  const dismissed = useQuery({ queryKey: DISMISSED_KEY, queryFn: () => api.dismissedAnnouncements(), staleTime: Infinity, retry: false });
  const previewed = useRef(false);
  const [current, setCurrent] = useState<{ announcement: Announcement; preview: boolean } | null>(null);

  useEffect(() => {
    if (current || composing) return;
    const preview = previewAnnouncement(window.location.search);
    if (preview) {
      // A preview shows once per page load; closing it must not bring it straight back.
      if (previewed.current) return;
      previewed.current = true;
      setCurrent({ announcement: preview, preview: true });
      return;
    }
    if (!dismissed.isSuccess) return;
    const due = pickAnnouncement(ANNOUNCEMENTS, Date.now(), new Set(dismissed.data));
    if (!due || wasShownThisSession(due.id)) return;
    markShownThisSession(due.id);
    setCurrent({ announcement: due, preview: false });
  }, [current, composing, dismissed.isSuccess, dismissed.data]);

  if (!current) return null;
  const { announcement, preview } = current;
  return (
    <AnnouncementDialog
      announcement={announcement}
      onClose={() => {
        setCurrent(null);
        if (preview) return;
        queryClient.setQueryData<string[]>(DISMISSED_KEY, (ids) => [...new Set([...(ids ?? []), announcement.id])]);
        // A failure is not shown or retried: at worst it appears once more on another device.
        api.dismissAnnouncement(announcement.id).catch(() => undefined);
      }}
    />
  );
}
