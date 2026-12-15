import { Suspense } from "react";
import { MailShell } from "../../_components/MailShell";
import { views, type View } from "../../_lib/api/types";

/** The views are a fixed set: prerender them, anything else is a 404. */
export const dynamicParams = false;
export function generateStaticParams() {
  // `folder`: one user folder (TASK-067), named by `?folder=`.
  return [...views, "folder" as const].map((view) => ({ view }));
}

export default async function MailPage({ params }: { params: Promise<{ view: string }> }) {
  const { view } = await params;
  // The shell reads ?mailbox= (useSearchParams), which needs a boundary in a prerendered page.
  return (
    <Suspense>
      <MailShell view={view as View} />
    </Suspense>
  );
}
