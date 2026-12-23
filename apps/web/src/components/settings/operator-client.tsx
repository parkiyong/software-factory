"use client";

import { useTheme } from "next-themes";
import { useState } from "react";
import { setOperatorHandleAction } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedControl } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import { SettingsShell } from "./settings-shell";

export function OperatorClient({
  currentHandle,
  proxyManaged,
}: {
  currentHandle: string;
  proxyManaged: boolean;
}) {
  const { theme, setTheme } = useTheme();
  const [handle, setHandle] = useState(currentHandle);
  const [status, setStatus] = useState<string | null>(null);

  return (
    <SettingsShell title="Operator">
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Display handle</CardTitle>
            <CardDescription>
              Used strictly for activity audit logs and job takeover ownership. Zero sign-in is required on internal networks.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {proxyManaged ? (
              <p className="rounded-md border border-border bg-muted/40 p-3 text-muted-foreground">
                Your handle (<span className="font-mono text-foreground">{currentHandle}</span>) is supplied by a trusted reverse proxy header (<code>FACTORY_TRUST_PROXY_HEADERS=true</code>).
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                  placeholder="local-operator"
                  className="max-w-xs font-mono"
                />
                <Button
                  size="sm"
                  onClick={async () => {
                    const r = await setOperatorHandleAction({ handle });
                    setStatus(r.ok ? `Saved as ${r.data?.handle}.` : r.error ?? "Invalid handle.");
                  }}
                >
                  Save handle
                </Button>
                {status && <span className="text-success-foreground">{status}</span>}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Appearance</CardTitle>
            <CardDescription>Choose Light, Dark, or follow your OS preference.</CardDescription>
          </CardHeader>
          <CardContent>
            <SegmentedControl
              ariaLabel="Theme preference"
              value={(theme === "light" || theme === "dark" ? theme : "system") as "light" | "dark" | "system"}
              onChange={(v) => setTheme(v)}
              options={[
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
                { value: "system", label: "System" },
              ]}
            />
          </CardContent>
        </Card>
      </div>
    </SettingsShell>
  );
}
