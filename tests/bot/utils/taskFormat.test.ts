import type { TaskFormatEmotes } from "@bot/utils/taskFormat";
import type { Task } from "@doist/todoist-api-typescript";
import {
  escapeMarkdownLinkText,
  formatDueDate,
  formatTaskInline,
  truncateTaskName,
} from "@bot/utils/taskFormat";

/** Builds a minimal Task for testing. */
function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    content: "Test task",
    url: "https://todoist.com/task/1",
    priority: 1,
    due: null,
    ...overrides,
  } as unknown as Task;
}

/** Builds a minimal due object for testing. */
function makeDue(
  date: string,
  datetime: string | null = null,
  dueString = "some date",
  isRecurring = false,
) {
  return { date, datetime, string: dueString, isRecurring, timezone: null };
}

const emotes: TaskFormatEmotes = {
  priorities: { 1: "🔴", 2: "🟠", 3: "🟡" },
  recurring: "🔁",
};

describe("taskFormat", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("escapeMarkdownLinkText", () => {
    it("should strip inline Markdown link syntax and keep link text", () => {
      // Act
      const result = escapeMarkdownLinkText("[amcx.fr](https://amcx.fr)");

      // Assert
      expect(result).toBe("amcx.fr");
    });

    it("should escape asterisks, underscores and backticks", () => {
      // Act
      const result = escapeMarkdownLinkText("**bold** _italic_ `code`");

      // Assert
      expect(result).toBe("\\*\\*bold\\*\\* \\_italic\\_ \\`code\\`");
    });

    it("should escape square brackets that are not part of a link", () => {
      // Act
      const result = escapeMarkdownLinkText("task [label]");

      // Assert
      expect(result).toBe("task \\[label\\]");
    });

    it("should escape backslashes before other characters", () => {
      // Act
      const result = escapeMarkdownLinkText("path\\to\\file");

      // Assert
      expect(result).toBe("path\\\\to\\\\file");
    });

    it("should return plain text unchanged", () => {
      // Act
      const result = escapeMarkdownLinkText("Buy groceries");

      // Assert
      expect(result).toBe("Buy groceries");
    });
  });

  describe("truncateTaskName", () => {
    it("should return content unchanged when shorter than max length", () => {
      // Arrange
      const content = "Short task";

      // Act
      const result = truncateTaskName(content);

      // Assert
      expect(result).toBe("Short task");
    });

    it("should return content unchanged when exactly at max length", () => {
      // Arrange
      const content = "A".repeat(80);

      // Act
      const result = truncateTaskName(content);

      // Assert
      expect(result).toBe(content);
    });

    it("should truncate and append ... when content exceeds max length", () => {
      // Arrange
      const content = "A".repeat(81);

      // Act
      const result = truncateTaskName(content);

      // Assert
      expect(result).toBe("A".repeat(80) + "...");
    });

    it("should use a custom maxLength", () => {
      // Arrange
      const content = "Hello World";

      // Act
      const result = truncateTaskName(content, 5);

      // Assert
      expect(result).toBe("Hello...");
    });
  });

  describe("formatTaskInline", () => {
    it("should format a basic task with title and url", () => {
      // Arrange
      const task = makeTask({ content: "Buy groceries", url: "https://todoist.com/task/1" });

      // Act
      const result = formatTaskInline(task, emotes);

      // Assert
      expect(result).toBe("[Buy groceries](https://todoist.com/task/1)");
    });

    it("should prepend priority emote for priority 2", () => {
      // Arrange
      const task = makeTask({ priority: 2 });

      // Act
      const result = formatTaskInline(task, emotes);

      // Assert
      expect(result).toContain("🟡 ");
    });

    it("should prepend priority emote for priority 4", () => {
      // Arrange
      const task = makeTask({ priority: 4 });

      // Act
      const result = formatTaskInline(task, emotes);

      // Assert
      expect(result).toContain("🔴 ");
    });

    it("should not prepend priority emote for priority 1", () => {
      // Arrange
      const task = makeTask({ priority: 1 });

      // Act
      const result = formatTaskInline(task, emotes);

      // Assert
      expect(result).not.toContain("🔴");
      expect(result).not.toContain("🟠");
      expect(result).not.toContain("🟡");
    });

    it("should append the recurring emote when task is recurring", () => {
      // Arrange
      const task = makeTask({ due: makeDue("2026-05-21", null, "May 21", true) });

      // Act
      const result = formatTaskInline(task, emotes);

      // Assert
      expect(result).toContain(" 🔁");
    });

    it("should not append recurring emote when task is not recurring", () => {
      // Arrange
      const task = makeTask({ due: makeDue("2026-05-21") });

      // Act
      const result = formatTaskInline(task, emotes);

      // Assert
      expect(result).not.toContain("🔁");
    });

    it("should append the date section when dateStr is provided", () => {
      // Arrange
      const task = makeTask();

      // Act
      const result = formatTaskInline(task, emotes, "<t:12345:d>");

      // Assert
      expect(result).toContain(" · <t:12345:d>");
    });

    it("should not append a date section when dateStr is null", () => {
      // Arrange
      const task = makeTask();

      // Act
      const result = formatTaskInline(task, emotes, null);

      // Assert
      expect(result).not.toContain(" · ");
    });

    it("should truncate the title with an ellipsis at maxTitleLength", () => {
      // Arrange
      const task = makeTask({ content: "A".repeat(49) });

      // Act
      const result = formatTaskInline(task, emotes, null, 48);

      // Assert
      expect(result).toContain("A".repeat(48) + "…");
    });

    it("should escape markdown characters in the title", () => {
      // Arrange
      const task = makeTask({ content: "**bold** task" });

      // Act
      const result = formatTaskInline(task, emotes);

      // Assert
      expect(result).toContain("\\*\\*bold\\*\\* task");
    });
  });

  describe("formatDueDate", () => {
    describe("when task has no due date", () => {
      it("should return null without fallback", () => {
        // Arrange
        const task = makeTask({ due: null });

        // Act
        const result = formatDueDate(task, "date");

        // Assert
        expect(result).toBeNull();
      });

      it("should return the fallback string when provided", () => {
        // Arrange
        const task = makeTask({ due: null });

        // Act
        const result = formatDueDate(task, "date", "No date");

        // Assert
        expect(result).toBe("No date");
      });
    });

    describe("when due date is not parseable", () => {
      it("should return task.due.string when available", () => {
        // Arrange
        const task = makeTask({ due: makeDue("not-a-date", null, "Some day") });

        // Act
        const result = formatDueDate(task, "date");

        // Assert
        expect(result).toBe("Some day");
      });

      it("should return the fallback when due.string is absent", () => {
        // Arrange
        const task = makeTask({
          due: { ...makeDue("not-a-date"), string: undefined as unknown as string },
        });

        // Act
        const result = formatDueDate(task, "date", "Fallback");

        // Assert
        expect(result).toBe("Fallback");
      });
    });

    describe("format: date", () => {
      it("should return a :d Discord timestamp for a date-only task", () => {
        // Arrange
        const dateStr = "2026-05-21";
        const task = makeTask({ due: makeDue(dateStr) });
        const expectedTs = Math.floor(new Date(dateStr).getTime() / 1000);

        // Act
        const result = formatDueDate(task, "date");

        // Assert
        expect(result).toBe(`<t:${expectedTs}:d>`);
      });

      it("should return a :d Discord timestamp even when task has a time component", () => {
        // Arrange
        const datetimeStr = "2026-05-21T14:30:00Z";
        const task = makeTask({ due: makeDue("2026-05-21", datetimeStr) });
        const expectedTs = Math.floor(new Date(datetimeStr).getTime() / 1000);

        // Act
        const result = formatDueDate(task, "date");

        // Assert
        expect(result).toBe(`<t:${expectedTs}:d>`);
      });
    });

    describe("format: time", () => {
      it("should return a :t timestamp when the task has a datetime", () => {
        // Arrange
        const datetimeStr = "2026-05-21T14:30:00Z";
        const task = makeTask({ due: makeDue("2026-05-21", datetimeStr) });
        const expectedTs = Math.floor(new Date(datetimeStr).getTime() / 1000);

        // Act
        const result = formatDueDate(task, "time");

        // Assert
        expect(result).toBe(`<t:${expectedTs}:t>`);
      });

      it("should return a :t timestamp when the date string contains T", () => {
        // Arrange
        const dateStr = "2026-05-21T14:30:00";
        const task = makeTask({ due: makeDue(dateStr) });
        const expectedTs = Math.floor(new Date(dateStr).getTime() / 1000);

        // Act
        const result = formatDueDate(task, "time");

        // Assert
        expect(result).toBe(`<t:${expectedTs}:t>`);
      });

      it("should return null when the task has no time component", () => {
        // Arrange
        const task = makeTask({ due: makeDue("2026-05-21") });

        // Act
        const result = formatDueDate(task, "time");

        // Assert
        expect(result).toBeNull();
      });
    });

    describe("format: full", () => {
      it("should return a :f timestamp when the task has a datetime", () => {
        // Arrange
        const datetimeStr = "2026-05-21T14:30:00Z";
        const task = makeTask({ due: makeDue("2026-05-21", datetimeStr) });
        const expectedTs = Math.floor(new Date(datetimeStr).getTime() / 1000);

        // Act
        const result = formatDueDate(task, "full");

        // Assert
        expect(result).toBe(`<t:${expectedTs}:f>`);
      });

      it("should return a :D timestamp for a date-only task", () => {
        // Arrange
        const dateStr = "2026-05-21";
        const task = makeTask({ due: makeDue(dateStr) });
        const expectedTs = Math.floor(new Date(dateStr).getTime() / 1000);

        // Act
        const result = formatDueDate(task, "full");

        // Assert
        expect(result).toBe(`<t:${expectedTs}:D>`);
      });

      it("should return the fallback when task has no due date", () => {
        // Arrange
        const task = makeTask({ due: null });

        // Act
        const result = formatDueDate(task, "full", "No due date");

        // Assert
        expect(result).toBe("No due date");
      });
    });
  });
});
