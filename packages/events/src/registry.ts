import type { z } from "zod";
import { AGENT_EVENT_SPECS } from "./agent.js";
import type { EventSpec } from "./define.js";
import { FACTORY_EVENT_SPECS } from "./factory.js";

export const EVENT_SPECS = [...AGENT_EVENT_SPECS, ...FACTORY_EVENT_SPECS] as const;

export type AnyEventSpec = (typeof EVENT_SPECS)[number];
export type EventType = AnyEventSpec["type"];
export type AgentEventSpec = (typeof AGENT_EVENT_SPECS)[number];
export type AgentEventType = AgentEventSpec["type"];
export type FactoryEventSpec = (typeof FACTORY_EVENT_SPECS)[number];
export type FactoryEventType = FactoryEventSpec["type"];

const SPEC_MAP = new Map<string, EventSpec>(EVENT_SPECS.map((s) => [s.type, s]));

export const LINE_SPECS: ReadonlyMap<string, EventSpec> = new Map(
  AGENT_EVENT_SPECS.map((s) => [s.type, s]),
);

export const HUMAN_TYPES: ReadonlySet<string> = new Set(
  EVENT_SPECS.filter((s) => "human" in s && s.human === true).map((s) => s.type),
);

export function specFor(type: string): EventSpec | undefined {
  return SPEC_MAP.get(type);
}

export type PayloadOf<T extends EventType> = z.infer<
  Extract<AnyEventSpec, { type: T }>["schema"]
>;

export interface StoredEvent<T extends EventType = EventType> {
  seq: number;
  stream: string;
  version: number;
  idempotencyKey: string;
  type: T;
  payload: PayloadOf<T>;
  actor: string | null;
  createdAtMs: number;
}
