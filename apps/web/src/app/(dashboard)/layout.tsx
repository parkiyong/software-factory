import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { latestEventSeq, listBoard, loadSettings } from "@factory/db";
import { PaletteProvider } from "@/components/palette/palette-provider";
import { AppShell } from "@/components/shell/app-shell";
import { BoardProvider } from "@/live/board-provider";
import { resolveOperator } from "@/operator";
import { getServices, loadSetupSteps } from "@/services";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const s = await getServices();
  const jar = await cookies();
  const sidebarCollapsed = jar.get("sidebar_state")?.value === "collapsed";
  const [initialCards, settings, setupSteps, initialSeq, { operator, proxyManaged }] =
    await Promise.all([
      listBoard(s.fdb, Date.now()),
      loadSettings(s.fdb),
      loadSetupSteps(),
      latestEventSeq(s.fdb),
      resolveOperator(),
    ]);

  return (
    <BoardProvider
      initialCards={initialCards}
      initialComputeUsdPerHour={settings.computeUsdPerHour}
      initialSetupSteps={setupSteps}
      operatorHandle={operator.handle}
      proxyManaged={proxyManaged}
      initialSeq={initialSeq}
    >
      <PaletteProvider initialSidebarCollapsed={sidebarCollapsed}>
        <AppShell>{children}</AppShell>
      </PaletteProvider>
    </BoardProvider>
  );
}
