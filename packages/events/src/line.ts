import { z } from "zod";
import { MAX_LINE_BYTES } from "./limits.js";
import { type AgentEventType, LINE_SPECS, type PayloadOf } from "./registry.js";

export const LINE_VERSION = 1 as const;

export class LineProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LineProtocolError";
  }
}

const RawLineEnvelope = z.strictObject({
  v: z.literal(LINE_VERSION),
  seq: z.number().int().positive(),
  at: z.string().min(1).max(64),
  type: z.string().min(1).max(64),
  p: z.unknown(),
});

export interface DriverLogLine<T extends AgentEventType = AgentEventType> {
  v: typeof LINE_VERSION;
  seq: number;
  at: string;
  type: T;
  p: PayloadOf<T>;
}

const encoder = new TextEncoder();

export function encodeLine<T extends AgentEventType>(
  seq: number,
  at: string,
  type: T,
  payload: PayloadOf<T>,
): string {
  const spec = LINE_SPECS.get(type);
  if (!spec) throw new LineProtocolError(`unknown line event type: ${type}`);
  const parsed = spec.schema.parse(payload);
  const json = JSON.stringify({ v: LINE_VERSION, seq, at, type, p: parsed });
  if (encoder.encode(json).byteLength > MAX_LINE_BYTES) {
    throw new LineProtocolError(`line ${seq} (${type}) exceeds ${MAX_LINE_BYTES} bytes`);
  }
  return json;
}

export function parseLine(raw: string): DriverLogLine {
  const trimmed = raw.trim();
  if (!trimmed) throw new LineProtocolError("empty log line");
  if (encoder.encode(trimmed).byteLength > MAX_LINE_BYTES) {
    throw new LineProtocolError(`log line exceeds ${MAX_LINE_BYTES} bytes`);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(trimmed);
  } catch (err) {
    throw new LineProtocolError(`invalid JSON in log line: ${String(err)}`);
  }
  const env = RawLineEnvelope.safeParse(decoded);
  if (!env.success) {
    throw new LineProtocolError(`invalid line envelope: ${env.error.message}`);
  }
  const spec = LINE_SPECS.get(env.data.type);
  if (!spec) {
    throw new LineProtocolError(`unknown driver event type: ${env.data.type}`);
  }
  const payload = spec.schema.safeParse(env.data.p);
  if (!payload.success) {
    throw new LineProtocolError(`invalid payload for ${env.data.type}: ${payload.error.message}`);
  }
  return {
    v: LINE_VERSION,
    seq: env.data.seq,
    at: env.data.at,
    type: env.data.type as AgentEventType,
    p: payload.data as PayloadOf<AgentEventType>,
  };
}
