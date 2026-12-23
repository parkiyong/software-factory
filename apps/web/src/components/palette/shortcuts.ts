export interface ShortcutEntry {
  keys: string[];
  action: string;
}

export interface ShortcutGroup {
  id: string;
  title: string;
  entries: ShortcutEntry[];
}

/**
 * Centralized 11-context shortcut registry driving both the `?` help dialog
 * and footer hints across the dashboard.
 */
export const KEYS: readonly ShortcutGroup[] = [
  {
    id: "anywhere",
    title: "Anywhere",
    entries: [
      { keys: ["⌘K", "Ctrl+K"], action: "Open Command Palette" },
      { keys: ["?"], action: "Show Keyboard Shortcuts" },
      { keys: ["["], action: "Collapse or expand sidebar" },
      { keys: ["Esc"], action: "Close dialog, menu, or overlay" },
    ],
  },
  {
    id: "palette",
    title: "Command Palette",
    entries: [
      { keys: ["↑", "↓"], action: "Move through results" },
      { keys: ["Enter"], action: "Open selected result or run action" },
    ],
  },
  {
    id: "home",
    title: "Home",
    entries: [
      { keys: ["/", "C"], action: "Focus the task composer" },
      { keys: ["Enter"], action: "Start the job" },
      { keys: ["Shift+Enter"], action: "Insert newline in task" },
    ],
  },
  {
    id: "jobs",
    title: "Jobs & Board",
    entries: [
      { keys: ["J", "K", "↑", "↓"], action: "Move through jobs" },
      { keys: ["H", "L", "←", "→"], action: "Move between board columns" },
      { keys: ["Enter"], action: "Open job in side panel" },
      { keys: ["Esc"], action: "Close side panel" },
      { keys: ["F"], action: "Open selected job full screen" },
    ],
  },
  {
    id: "inbox",
    title: "Inbox",
    entries: [
      { keys: ["J", "K", "↑", "↓"], action: "Next / previous item" },
      { keys: ["Enter"], action: "Open job detail" },
      { keys: ["Y"], action: "Confirm primary action" },
      { keys: ["N"], action: "Dismiss item" },
      { keys: ["Esc"], action: "Blur answer box" },
    ],
  },
  {
    id: "activity",
    title: "Activity",
    entries: [
      { keys: ["J", "K", "↑", "↓"], action: "Move through entries" },
      { keys: ["Enter"], action: "Open entry's job or target page" },
    ],
  },
  {
    id: "health",
    title: "Health",
    entries: [
      { keys: ["1–5"], action: "Jump directly to check row" },
      { keys: ["J", "K", "↑", "↓"], action: "Next / previous check" },
    ],
  },
  {
    id: "builds",
    title: "Health Build Chart",
    entries: [
      { keys: ["←", "→"], action: "Step through recent 90 builds" },
      { keys: ["Home", "End"], action: "Jump to first / latest build" },
      { keys: ["Esc"], action: "Stop inspecting" },
    ],
  },
  {
    id: "spend",
    title: "Spend Chart",
    entries: [
      { keys: ["←", "→"], action: "Step through time buckets" },
      { keys: ["Home", "End"], action: "First / last bucket" },
      { keys: ["Esc"], action: "Stop inspecting" },
    ],
  },
  {
    id: "review",
    title: "Job · Diff Review",
    entries: [
      { keys: ["J", "K"], action: "Next / previous changed file" },
      { keys: ["V"], action: "Toggle file viewed" },
      { keys: ["S"], action: "Toggle Split vs. Unified diff view" },
      { keys: ["C"], action: "Add inline comment on focused line" },
      { keys: ["N"], action: "Jump to next comment" },
      { keys: ["R"], action: "Open Finish Review popover" },
    ],
  },
  {
    id: "forms",
    title: "Takeover Command",
    entries: [
      { keys: ["Enter"], action: "Execute command" },
      { keys: ["Shift+Enter"], action: "Insert newline" },
    ],
  },
];
