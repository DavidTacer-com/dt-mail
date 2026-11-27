import { MailShell } from "../../_components/MailShell";
import { views, type View } from "../../_lib/api/types";

/** The views are a fixed set: prerender them, anything else is a 404. */
export const dynamicParams = false;
export function generateStaticParams() {
  return views.map((view) => ({ view }));
}

export default async function MailPage({ params }: { params: Promise<{ view: string }> }) {
  const { view } = await params;
  return <MailShell view={view as View} />;
}
