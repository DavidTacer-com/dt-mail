import { Suspense } from "react";
import { MailShell } from "../../_components/MailShell";

/** Načrtovano (TASK-065): the scheduled sends, in the mail shell. */
export default function ScheduledPage() {
  return (
    <Suspense>
      <MailShell view="drafts" scheduled />
    </Suspense>
  );
}
