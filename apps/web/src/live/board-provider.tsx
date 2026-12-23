"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { inboxOf, type BoardCard, type InboxItem, type SetupStep } from "@factory/core";
import { useEventSource, type FeedStatus } from "./use-event-source";
import { useNow } from "./use-now";

export interface BoardContextValue {
  cards: BoardCard[];
  inbox: InboxItem[];
  computeUsdPerHour: number;
  setupSteps: SetupStep[];
  operatorHandle: string;
  proxyManaged: boolean;
  feedStatus: FeedStatus;
  seq: number;
}

const BoardContext = createContext<BoardContextValue | null>(null);

export function BoardProvider({
  initialCards,
  initialComputeUsdPerHour,
  initialSetupSteps,
  operatorHandle,
  proxyManaged,
  initialSeq = 0,
  children,
}: {
  initialCards: BoardCard[];
  initialComputeUsdPerHour: number;
  initialSetupSteps: SetupStep[];
  operatorHandle: string;
  proxyManaged: boolean;
  initialSeq?: number;
  children: ReactNode;
}) {
  const [cards, setCards] = useState<BoardCard[]>(initialCards);
  const [computeUsdPerHour, setComputeUsdPerHour] = useState(initialComputeUsdPerHour);
  const [seq, setSeq] = useState(initialSeq);
  const now = useNow();

  const feedStatus = useEventSource("/api/board/stream", {
    board: (raw) => {
      try {
        const parsed = JSON.parse(raw) as {
          seq: number;
          cards: BoardCard[];
          computeUsdPerHour: number;
        };
        if (Array.isArray(parsed.cards)) {
          setCards(parsed.cards);
          setComputeUsdPerHour(parsed.computeUsdPerHour ?? initialComputeUsdPerHour);
          setSeq(parsed.seq ?? seq);
        }
      } catch {
        // ignore malformed frame
      }
    },
  });

  const inbox = useMemo(() => inboxOf(cards, now), [cards, now]);

  const value = useMemo<BoardContextValue>(
    () => ({
      cards,
      inbox,
      computeUsdPerHour,
      setupSteps: initialSetupSteps,
      operatorHandle,
      proxyManaged,
      feedStatus,
      seq,
    }),
    [cards, inbox, computeUsdPerHour, initialSetupSteps, operatorHandle, proxyManaged, feedStatus, seq],
  );

  return <BoardContext.Provider value={value}>{children}</BoardContext.Provider>;
}

export function useBoard(): BoardContextValue {
  const ctx = useContext(BoardContext);
  if (!ctx) throw new Error("useBoard must be used inside BoardProvider");
  return ctx;
}
