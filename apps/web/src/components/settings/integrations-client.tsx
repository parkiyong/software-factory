"use client";

import { useState } from "react";
import { saveGitHubAppAction, saveTeamsAction, testTeamsCardAction } from "@/app/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SettingsShell } from "./settings-shell";

export function IntegrationsClient({
  github,
  teams,
}: {
  github: { configured: boolean; appId: number | null; slug: string | null; ownerLogin: string | null; installationId: number | null };
  teams: { configured: boolean; enabled: boolean; mode: string; hasWebhook: boolean; hasBot: boolean };
}) {
  const [appId, setAppId] = useState(github.appId?.toString() ?? "");
  const [slug, setSlug] = useState(github.slug ?? "");
  const [owner, setOwner] = useState(github.ownerLogin ?? "");
  const [clientId, setClientId] = useState("");
  const [installId, setInstallId] = useState(github.installationId?.toString() ?? "");
  const [pem, setPem] = useState("");
  const [whSecret, setWhSecret] = useState("");
  const [ghMsg, setGhMsg] = useState<string | null>(null);

  const [teamsMode, setTeamsMode] = useState<"webhook" | "bot">(teams.mode === "bot" ? "bot" : "webhook");
  const [teamsEnabled, setTeamsEnabled] = useState(teams.enabled);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [botAppId, setBotAppId] = useState("");
  const [botPassword, setBotPassword] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [teamsMsg, setTeamsMsg] = useState<string | null>(null);

  return (
    <SettingsShell title="Integrations">
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <span>GitHub App</span>
              <Badge variant={github.configured ? "success" : "warning"}>
                {github.configured ? `Connected (${github.slug})` : "Not configured"}
              </Badge>
            </CardTitle>
            <CardDescription>
              Mints short-lived installation tokens for cloning, PR opening, CI polling, and optional webhooks.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="App ID" />
              <Input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="App slug" />
              <Input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="Owner login / org" />
              <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Client ID" />
              <Input value={installId} onChange={(e) => setInstallId(e.target.value)} placeholder="Installation ID (optional)" />
              <Input type="password" value={whSecret} onChange={(e) => setWhSecret(e.target.value)} placeholder="Webhook secret (optional)" />
            </div>
            <Textarea
              value={pem}
              onChange={(e) => setPem(e.target.value)}
              placeholder="-----BEGIN RSA PRIVATE KEY-----"
              className="font-mono text-[11px]"
            />
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{ghMsg}</span>
              <Button
                size="sm"
                onClick={async () => {
                  const r = await saveGitHubAppAction({
                    appId: Number.parseInt(appId, 10) || 0,
                    slug,
                    ownerLogin: owner,
                    clientId,
                    installationId: installId ? Number.parseInt(installId, 10) : null,
                    privateKeyPem: pem,
                    webhookSecret: whSecret || undefined,
                  });
                  setGhMsg(r.ok ? "GitHub App saved encrypted." : r.error ?? "Save failed.");
                  if (r.ok) setPem("");
                }}
              >
                Save GitHub App
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <span>Microsoft Teams</span>
                <Badge variant={teams.enabled ? "success" : "outline"}>
                  {teams.enabled ? `${teams.mode} enabled` : "Disabled"}
                </Badge>
              </CardTitle>
              <CardDescription>
                Outbound Workflows Adaptive Card webhook (zero inbound ports) or optional Bot Framework mode.
              </CardDescription>
            </div>
            <Switch checked={teamsEnabled} onCheckedChange={setTeamsEnabled} label="Enable Microsoft Teams" />
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="flex items-center gap-2">
              <select
                value={teamsMode}
                onChange={(e) => setTeamsMode(e.target.value as "webhook" | "bot")}
                className="focus-ring h-8 rounded-md border border-input bg-card px-2 text-xs"
              >
                <option value="webhook">Workflows Webhook (outbound only)</option>
                <option value="bot">Bot Framework (interactive)</option>
              </select>
            </div>
            <Input
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder={teams.hasWebhook ? "Webhook URL stored (enter to replace)" : "https://...workflows.office.com/..."}
            />
            {teamsMode === "bot" && (
              <div className="grid gap-2 sm:grid-cols-3">
                <Input value={botAppId} onChange={(e) => setBotAppId(e.target.value)} placeholder="Bot App ID" />
                <Input type="password" value={botPassword} onChange={(e) => setBotPassword(e.target.value)} placeholder="Bot App Password" />
                <Input value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="Tenant ID" />
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">{teamsMsg}</span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    const r = await testTeamsCardAction();
                    setTeamsMsg(r.ok ? "Test card sent." : r.error ?? "Failed.");
                  }}
                >
                  Send test card
                </Button>
                <Button
                  size="sm"
                  onClick={async () => {
                    const r = await saveTeamsAction({
                      mode: teamsMode,
                      enabled: teamsEnabled,
                      webhookUrl: webhookUrl || undefined,
                      botAppId: botAppId || undefined,
                      botAppPassword: botPassword || undefined,
                      tenantId: tenantId || undefined,
                    });
                    setTeamsMsg(r.ok ? "Teams settings saved." : r.error ?? "Save failed.");
                  }}
                >
                  Save Teams
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Adapter Registry</CardTitle>
            <CardDescription>
              Pluggable source, chat, and sandbox adapters active in this deployment.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 text-xs sm:grid-cols-3">
            <div className="rounded-md border border-border p-3">
              <div className="font-medium">Issue Sources</div>
              <p className="mt-1 text-muted-foreground">Dashboard · GitHub Issues</p>
            </div>
            <div className="rounded-md border border-border p-3">
              <div className="font-medium">Chat Adapters</div>
              <p className="mt-1 text-muted-foreground">Microsoft Teams</p>
            </div>
            <div className="rounded-md border border-border p-3">
              <div className="font-medium">Sandbox Provider</div>
              <p className="mt-1 text-muted-foreground">Docker Engine API</p>
            </div>
          </CardContent>
        </Card>
      </div>
    </SettingsShell>
  );
}
