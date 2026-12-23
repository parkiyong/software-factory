"use client";

import { useSearchParams } from "next/navigation";
import { ChevronDownIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { HARNESSES, type AutonomyMode, type HarnessId } from "@factory/core";
import {
  addRepoAction,
  deleteRepoSecretAction,
  rebuildWarmSnapshotAction,
  saveRepoPolicyAction,
  saveRepoSecretAction,
  syncRepoAction,
  toggleRepoAction,
} from "@/app/actions";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface RepoItem {
  fullName: string;
  enabled: boolean;
  autonomy: AutonomyMode;
  requireReview: boolean;
  defaultHarness: HarnessId | null;
  defaultModel: string | null;
  maxInFlight: number | null;
  onboardingStatus: string;
  secrets: Array<{ name: string; allowInChecks: boolean }>;
}

export function ReposClient({ repos }: { repos: RepoItem[] }) {
  const params = useSearchParams();
  const [openRepo, setOpenRepo] = useState<string | null>(params.get("open"));
  const [newRepo, setNewRepo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <Page title="Repositories" width="5xl" trail={<span className="tabular-nums">{repos.length} connected</span>}>
      <div className="space-y-4">
        <Card>
          <CardContent className="flex flex-wrap items-center gap-2 p-3">
            <Input
              value={newRepo}
              onChange={(e) => setNewRepo(e.target.value)}
              placeholder="owner/repo (e.g. acme/service)"
              className="max-w-sm font-mono"
            />
            <Button
              size="sm"
              disabled={busy || !newRepo.trim()}
              onClick={async () => {
                setBusy(true);
                setError(null);
                const r = await addRepoAction({ fullName: newRepo.trim() });
                setBusy(false);
                if (!r.ok) setError(r.error ?? "Failed to add repo.");
                else setNewRepo("");
              }}
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>Add repository</span>
            </Button>
            {error && <span className="text-xs text-destructive-foreground">{error}</span>}
          </CardContent>
        </Card>

        {repos.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
            No repositories added yet. Enter an owner/repo above to begin.
          </p>
        ) : (
          <div className="space-y-2">
            {repos.map((repo) => {
              const isOpen = openRepo === repo.fullName;
              return (
                <RepoRow
                  key={repo.fullName}
                  repo={repo}
                  isOpen={isOpen}
                  onToggleOpen={() => {
                    const next = isOpen ? null : repo.fullName;
                    setOpenRepo(next);
                    const url = new URL(window.location.href);
                    if (next) url.searchParams.set("open", next);
                    else url.searchParams.delete("open");
                    window.history.replaceState(null, "", url.toString());
                  }}
                />
              );
            })}
          </div>
        )}
      </div>
    </Page>
  );
}

function RepoRow({
  repo,
  isOpen,
  onToggleOpen,
}: {
  repo: RepoItem;
  isOpen: boolean;
  onToggleOpen: () => void;
}) {
  const [autonomy, setAutonomy] = useState<AutonomyMode>(repo.autonomy);
  const [requireReview, setRequireReview] = useState(repo.requireReview);
  const [defaultHarness, setDefaultHarness] = useState<string>(repo.defaultHarness ?? "");
  const [defaultModel, setDefaultModel] = useState(repo.defaultModel ?? "");
  const [maxInFlight, setMaxInFlight] = useState(repo.maxInFlight?.toString() ?? "");
  const [secretName, setSecretName] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [allowInChecks, setAllowInChecks] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  return (
    <Card>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <button
          type="button"
          onClick={onToggleOpen}
          className="focus-ring flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <ChevronDownIcon
            className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")}
          />
          <span className="truncate font-mono text-[13px] font-medium">{repo.fullName}</span>
          <Badge variant={repo.enabled ? "success" : "outline"}>
            {repo.enabled ? repo.onboardingStatus : "Disabled"}
          </Badge>
        </button>
        <div className="flex items-center gap-2">
          <Switch
            label={`Enable ${repo.fullName}`}
            checked={repo.enabled}
            onCheckedChange={(v) => void toggleRepoAction({ repo: repo.fullName, enabled: v })}
          />
        </div>
      </div>

      {isOpen && (
        <div className="space-y-5 border-t border-border p-4 text-xs">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => void syncRepoAction({ repo: repo.fullName })}>
              <RefreshCwIcon className="h-3.5 w-3.5" />
              <span>Refresh recipe</span>
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void rebuildWarmSnapshotAction({ repo: repo.fullName })}>
              Rebuild warm image
            </Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-muted-foreground">Autonomy mode</span>
              <select
                value={autonomy}
                onChange={(e) => setAutonomy(e.target.value as AutonomyMode)}
                className="focus-ring h-8 w-full rounded-md border border-input bg-card px-2 text-xs"
              >
                <option value="off">Off (always wait for human merge)</option>
                <option value="trial">Trial (PR + assessment, manual merge)</option>
                <option value="merge_when_confident">Merge when confident</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Default harness override</span>
              <select
                value={defaultHarness}
                onChange={(e) => setDefaultHarness(e.target.value)}
                className="focus-ring h-8 w-full rounded-md border border-input bg-card px-2 text-xs"
              >
                <option value="">Workspace default</option>
                {Object.values(HARNESSES).map((h) => (
                  <option key={h.id} value={h.id}>{h.label}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Default model override</span>
              <Input value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} placeholder="Workspace default" />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Max concurrent jobs</span>
              <Input
                type="number"
                min={1}
                max={32}
                value={maxInFlight}
                onChange={(e) => setMaxInFlight(e.target.value)}
                placeholder="Workspace limit"
              />
            </label>
          </div>

          <div className="flex items-center justify-between">
            <label className="inline-flex items-center gap-2">
              <Switch checked={requireReview} onCheckedChange={setRequireReview} label="Require review approval" />
              <span>Require human review approval before auto-merge</span>
            </label>
            <Button
              size="sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const r = await saveRepoPolicyAction({
                  repo: repo.fullName,
                  autonomy,
                  requireReview,
                  defaultHarness: defaultHarness || null,
                  defaultModel: defaultModel.trim() || null,
                  maxInFlight: maxInFlight ? Number.parseInt(maxInFlight, 10) : null,
                });
                setBusy(false);
                setNote(r.ok ? "Policy saved." : r.error ?? "Save failed.");
              }}
            >
              Save policy
            </Button>
          </div>

          {note && <p className="text-[11px] text-success-foreground">{note}</p>}

          <div className="space-y-2 border-t border-border pt-4">
            <h4 className="font-medium text-foreground">Write-only encrypted secrets</h4>
            {repo.secrets.length > 0 && (
              <ul className="divide-y divide-border rounded-md border border-border">
                {repo.secrets.map((sec) => (
                  <li key={sec.name} className="flex items-center justify-between px-3 py-1.5">
                    <span className="font-mono">
                      {sec.name}
                      {sec.allowInChecks && <Badge variant="outline" className="ml-2">checks</Badge>}
                    </span>
                    <button
                      type="button"
                      aria-label={`Delete ${sec.name}`}
                      onClick={() => void deleteRepoSecretAction({ repo: repo.fullName, name: sec.name })}
                      className="focus-ring rounded p-1 text-muted-foreground hover:text-destructive-foreground"
                    >
                      <Trash2Icon className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid gap-2 sm:grid-cols-[180px_minmax(0,1fr)_auto]">
              <Input
                value={secretName}
                onChange={(e) => setSecretName(e.target.value.toUpperCase())}
                placeholder="SECRET_NAME"
                className="font-mono"
              />
              <Input
                type="password"
                value={secretValue}
                onChange={(e) => setSecretValue(e.target.value)}
                placeholder="Secret value (never shown again)"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || !secretName || !secretValue}
                onClick={async () => {
                  setBusy(true);
                  const r = await saveRepoSecretAction({
                    repo: repo.fullName,
                    name: secretName,
                    value: secretValue,
                    allowInChecks,
                  });
                  setBusy(false);
                  if (r.ok) {
                    setSecretName("");
                    setSecretValue("");
                    setNote("Secret stored encrypted.");
                  } else {
                    setNote(r.error ?? "Failed to store secret.");
                  }
                }}
              >
                Save secret
              </Button>
            </div>
            <label className="inline-flex items-center gap-2 text-muted-foreground">
              <input
                type="checkbox"
                checked={allowInChecks}
                onChange={(e) => setAllowInChecks(e.target.checked)}
              />
              <span>Permit during PR recipe check runs</span>
            </label>
          </div>
        </div>
      )}
    </Card>
  );
}
