import { OfflineScreen } from "../_components/OfflineScreen";

/** Shown by the service worker when a page is opened without a connection and was never kept (TASK-022-1). */
export default function OfflinePage() {
  return <OfflineScreen />;
}
