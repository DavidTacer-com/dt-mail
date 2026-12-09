import { useT } from "../_lib/i18n";

/**
 * The "Osnutek" marker (TASK-054), Outlook-like: red text on a red outline, in the conversation's rows, the open
 * message and the thread list. The word is there (not colour alone), so a screen reader reads it too; `--dt-color-danger`
 * has its own light and dark values.
 */
export function DraftBadge({ className = "" }: { className?: string }) {
  const { t } = useT();
  return (
    <span data-draft-badge className={`inline-block shrink-0 rounded-[3px] border border-danger px-1.5 text-[11.5px] leading-[1.5] font-bold text-danger ${className}`}>
      {t("list.badge.draft")}
    </span>
  );
}
