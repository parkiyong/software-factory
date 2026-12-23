"use client";

import { useState } from "react";
import { HARNESSES, type HarnessId, type HarnessMeta } from "@factory/core";
import { connectHarnessAction, disconnectHarnessAction } from "@/app/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SettingsShell } from "./settings-shell";

export function HarnessesClient({
  connected,
}: {
  connected: Array<{ harness: HarnessId; method: string; status: string }>;
}) {
  const byId = new Map(connected.map((c) => [c.harness, c]));
  return (
    <SettingsShell title="Harnesses">
      <div className="space-y-4">
        {Object.values(HARNESSES).map((h) => (
          <HarnessCard key={h.id} meta={h} connection={byId.get(h.id) ?? null} />
        ))}
      </div>
    </SettingsShell>
  );
}

function HarnessCard({
  meta,
  connection,
}: {
  meta: HarnessMeta;
  connection: { harness: HarnessId; method: string; status: string } | null;
}) {
  const [credential, setCredential] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            <span>{meta.label}</span>
            <Badge variant={connection ? "success" : "outline"}>
              {connection ? `Connected (${connection.method})` : "Not connected"}
            </Badge>
          </CardTitle>
          <CardDescription>
            Default model: <span className="font-mono">{meta.defaultModel}</span>
            {meta.supportsSessionResume ? " · Supports session resume" : " · Resume via context summary"}
          </CardDescription>
        </div>
        {connection && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await disconnectHarnessAction({ harness: meta.id });
              setBusy(false);
            }}
          >
            Disconnect
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2 text-xs">
        <div className="flex flex-wrap gap-2">
          <Input
            type="password"
            value={credential}
            onChange={(e) => setCredential(e.target.value)}
            placeholder={`API key or token for ${meta.label}`}
            className="max-w-md font-mono"
          />
          <Button
            size="sm"
            disabled={busy || !credential.trim()}
            onClick={async () => {
              setBusy(true);
              const r = await connectHarnessAction({
                harness: meta.id,
                method: "api_key",
                credential: credential.trim(),
              });
              setBusy(false);
              if (r.ok) {
                setCredential("");
                setNote("Stored encrypted.");
              } else {
                setNote(r.error ?? "Failed.");
              }
            }}
          >
            Connect
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Command: <span className="font-mono">{meta.command}</span>
          {meta.termsNotice ? ` · ${meta.termsNotice}` : ""}
        </p>
        {note && <p className="text-[11px] text-success-foreground">{note}</p>}
      </CardContent>
    </Card>
  );
}
