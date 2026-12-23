export const TEXT_MAX = 16_000;
export const PREVIEW_MAX = 500;
export const TITLE_MAX = 240;
export const MAX_LINE_BYTES = 64 * 1024;
export const COMMAND_OUTPUT_MAX_BYTES = 256 * 1024;

export const SCREENSHOT_LIMITS = {
  count: 4,
  maxBytes: 4 * 1024 * 1024,
  maxWidth: 4096,
  maxHeight: 4096,
  captionMax: 240,
} as const;

export function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}
