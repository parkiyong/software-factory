"use client";

import { useState } from "react";
import { HARNESSES, type HarnessId } from "@factory/core";
import { saveWorkspaceSettingsAction } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SettingsShell } from "./settings-shell";

export function GeneralSettingsClient({
  defaultHarness,
  defaultModel,
  maxInFlight,
  computeUsdPerHour,
  retentionDays,
}: {
  defaultHarness: HarnessId;
  defaultModel: string | null;
  maxInFlight: number;
  computeUsdPerHour: number;
  retentionDays: number;
}) {
  const [h, setH] = useState<HarnessId>(defaultHarness);
  const [m, setM] = useState(defaultModel ?? "");
  const [max, setMax] = useState(String(maxInFlight));
  const [rate, setRate] = useState(String(computeUsdPerHour));
  const [status, setStatus] = useState<string | null>(null);

  return (
    <SettingsShell title="Settings">
      <Card>
        <CardHeader>
          <CardTitle>General workspace defaults</CardTitle>
          <CardDescription>
            Applied when a repository does not specify an override. Retention window: {retentionDays} days.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-muted-foreground">Default harness</span>
              <select
                value={h}
                onChange={(e) => setH(e.target.value as HarnessId)}
                className="focus-ring h-8 w-full rounded-md border border-input bg-card px-2 text-xs"
              >
                {Object.values(HARNESSES).map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Default model</span>
              <Input value={m} onChange={(e) => setM(e.target.value)} placeholder="Harness default" />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Max concurrent jobs</span>
              <Input type="number" min={1} max={64} value={max} onChange={(e) => setMax(e.target.value)} />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Compute cost estimate (USD/hr)</span>
              <Input type="number" step="0.01" min={0} value={rate} onChange={(e) => setRate(e.target.value)} />
            </label>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-success-foreground">{status}</span>
            <Button
              size="sm"
              onClick={async () => {
                const res = await saveWorkspaceSettingsAction({
                  defaultHarness: h,
                  defaultModel: m.trim() || null,
                  maxInFlight: Number.parseInt(max, 10) || 4,
                  computeUsdPerHour: Number.parseFloat(rate) || 0,
                });
                setStatus(res.ok ? "Saved." : res.error ?? "Failed.");
              }}
            >
              Save defaults
            </Button>
          </div>
        </CardContent>
      </Card>
    </SettingsShell>
  );
}
