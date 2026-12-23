import type { Task } from "@doist/todoist-api-typescript";

/** Subset of the bot emote config required for task formatting. */
export interface TaskFormatEmotes {
  priorities: Record<number, string>;
  recurring: string;
}

const DEFAULT_TASK_NAME_MAX_LENGTH = 80;

/**
 * Strips inline Markdown link syntax and escapes Discord markdown characters
 * for safe use as masked link text inside Components v2 TextDisplay.
 *
 * Backslash escapes are not honored inside masked link text by Discord's
 * TextDisplay renderer, so [text](url) patterns must be stripped first
 * (link text is kept, URL is discarded) before escaping the remaining chars.
 *
 * @param content raw text to escape
 * @returns content safe to embed inside [content](url) in a TextDisplay
 */
export function escapeMarkdownLinkText(content: string): string {
  const stripped = content.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  return stripped
    .replace(/\\/g, "\\\\")
    .replace(/\*/g, "\\*")
    .replace(/_/g, "\\_")
    .replace(/`/g, "\\`")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/~/g, "\\~");
}

/**
 * Truncates a task name to the given max length, appending "..." if truncated.
 *
 * @param content the raw task title
 * @param maxLength maximum characters before truncation (or default)
 */
export function truncateTaskName(
  content: string,
  maxLength = DEFAULT_TASK_NAME_MAX_LENGTH,
): string {
  return content.length > maxLength
    ? content.substring(0, maxLength) + "..."
    : content;
}

/**
 * Formats a Todoist task as a compact inline string for Discord list displays,
 * notifications, digests, etc.
 *
 * Output: `[priorityEmote] [title](url) [recurringEmote] · dateStr`
 * No leading "- ": the caller is responsible for the list marker.
 *
 * @param task the Todoist task to format
 * @param emotes emote config providing priority and recurring icons
 * @param dateStr pre-computed Discord timestamp or display string; omit for no date
 * @param maxTitleLength maximum characters for the task title before truncation
 */
export function formatTaskInline(
  task: Task,
  emotes: TaskFormatEmotes,
  dateStr: string | null = null,
  maxTitleLength = 48,
): string {
  const priorityPrefix = task.priority > 1
    ? emotes.priorities[(5 - task.priority) as keyof typeof emotes.priorities] + " "
    : "";
  const raw = task.content.length > maxTitleLength
    ? `${task.content.slice(0, maxTitleLength)}…`
    : task.content;
  const recurringStr = task.due?.isRecurring ? ` ${emotes.recurring}` : "";

  return priorityPrefix
    + `[${escapeMarkdownLinkText(raw)}](${task.url})`
    + recurringStr + (dateStr ? ` · ${dateStr}` : "");
}

/**
 * Parses a Unix timestamp in seconds from a task's due date, or null on failure.
 * Returns null when both datetime and date are absent, or the date is not parseable.
 */
function dueTimestamp(task: Task): number | null {
  const src = task.due?.datetime ?? task.due?.date;
  if (!src) {
    return null;
  }
  const seconds = Math.floor(new Date(src).getTime() / 1000);
  return Number.isNaN(seconds) ? null : seconds;
}

/**
 * Formats a task's due date as a Discord timestamp.
 *
 * Formats:
 * - "time": shows time (:t) if the task has a time component, null otherwise
 * - "date": shows short date (:d) unconditionally
 * - "full": shows full date/time (:f) or long date (:D) depending on
 *   whether the task has a time component
 *
 * Falls back to task.due.string when the timestamp cannot be parsed.
 * Returns null (or the fallback) when the task has no due date.
 */
export function formatDueDate(
  task: Task,
  format: "time" | "date" | "full",
): string | null;
export function formatDueDate(
  task: Task,
  format: "time" | "date" | "full",
  fallback: string,
): string;
export function formatDueDate(
  task: Task,
  format: "time" | "date" | "full",
  fallback?: string,
): string | null {
  if (!task.due) {
    return fallback ?? null;
  }
  const timestamp = dueTimestamp(task);
  if (timestamp === null) {
    return task.due.string ?? fallback ?? null;
  }
  const hasTime = !!task.due.datetime || (task.due.date?.includes("T") ?? false);
  if (format === "time") {
    return hasTime ? `<t:${timestamp}:t>` : null;
  }
  if (format === "full") {
    return `<t:${timestamp}:${hasTime ? "f" : "D"}>`;
  }
  return `<t:${timestamp}:d>`;
}
