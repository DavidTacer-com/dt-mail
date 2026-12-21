"use client";
import { useT } from "../_lib/i18n";
import { snoozeTime } from "../_lib/snooze";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";

/**
 * "Back from snooze" mark (TASK-075): the clock in the brand colour, shown while `wokeAt` still explains why the
 * conversation sits where it does (the api sets it only then). The tooltip is the wake time; the icon's own label
 * carries it for screen readers and touch, where tooltips never show.
 */
export function WokeMark({ wokeAt, className = "" }: { wokeAt: string; className?: string }) {
  const { t, locale } = useT();
  const text = t("snooze.woke", { time: snoozeTime(wokeAt, locale) });
  return (
    <Tooltip label={text}>
      <span data-woke-mark className={`flex shrink-0 items-center text-brand ${className}`}>
        <Icon name="snoozed" size={15} label={text} />
      </span>
    </Tooltip>
  );
}
