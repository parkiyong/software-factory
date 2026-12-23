import type { z } from "zod";

export const STREAM_KINDS = [
  "job",
  "attempt",
  "turn",
  "command",
  "delivery",
  "repo",
  "settings",
  "source",
  "chat",
  "setup",
] as const;
export type StreamKind = (typeof STREAM_KINDS)[number];

export interface EventSpec<TType extends string = string, TSchema extends z.ZodType = z.ZodType> {
  readonly type: TType;
  readonly stream: StreamKind;
  readonly schema: TSchema;
  readonly human?: true;
  readonly line?: true;
}

export function defineEvent<TType extends string, TSchema extends z.ZodType>(
  spec: EventSpec<TType, TSchema>,
): EventSpec<TType, TSchema> {
  return spec;
}
