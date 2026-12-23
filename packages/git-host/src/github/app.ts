import crypto from "node:crypto";
import type {
  EvidenceUploadFile,
  EvidenceUploadResult,
  GitCheckSummary,
  GitFileChange,
  GitHostAdapter,
  GitHubInstallation,
  GitHubRepoSummary,
  GitIssue,
  GitIssueComment,
  GitPullRequest,
  GitTokenScope,
} from "../adapter.js";
import { isGithubWorkflowPath } from "./policy.js";

export interface GitHubAppCredentials {
  appId: number;
  privateKeyPem: string;
  installationId: number;
  webhookSecret?: string;
}

export function verifyGithubWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=") || !secret) return false;
  const expected = `sha256=${crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
  const a = Buffer.from(signatureHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function createGitHubAppJwt(appId: number, privateKeyPem: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iat: nowSec - 60, exp: nowSec + 540, iss: String(appId) }));
  const signingInput = `${header}.${payload}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), privateKeyPem);
  return `${signingInput}.${base64url(sig)}`;
}

const SCOPE_PERMISSIONS: Readonly<Record<GitTokenScope, Record<string, string>>> = {
  clone: { contents: "read" },
  push: { contents: "write" },
  pullRequests: { contents: "write", pull_requests: "write", issues: "write", checks: "read" },
};

export class GitHubAppAdapter implements GitHostAdapter {
  public readonly kind = "github";
  private readonly apiBase: string;
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly creds: GitHubAppCredentials,
    opts: { apiBase?: string; fetchFn?: typeof fetch } = {},
  ) {
    this.apiBase = (opts.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private async appRequest<T>(method: string, urlPath: string, body?: unknown): Promise<T> {
    const jwt = createGitHubAppJwt(this.creds.appId, this.creds.privateKeyPem);
    const res = await this.fetchFn(`${this.apiBase}${urlPath}`, {
      method,
      headers: {
        authorization: `Bearer ${jwt}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`GitHub App API ${method} ${urlPath} returned ${res.status}: ${await res.text()}`);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  private async repoRequest<T>(
    repo: string,
    scope: GitTokenScope,
    method: string,
    urlPath: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ status: number; data: T; headers: Headers }> {
    const { token } = await this.mintToken(repo, scope);
    const res = await this.fetchFn(`${this.apiBase}${urlPath}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 304 || res.status === 404) {
      return { status: res.status, data: undefined as T, headers: res.headers };
    }
    if (!res.ok) {
      throw new Error(`GitHub API ${method} ${urlPath} returned ${res.status}: ${await res.text()}`);
    }
    return {
      status: res.status,
      data: (res.status === 204 ? undefined : await res.json()) as T,
      headers: res.headers,
    };
  }

  async mintToken(repo: string, scope: GitTokenScope): Promise<{ token: string; expiresAt: string }> {
    const repoName = repo.split("/")[1];
    if (!repoName) throw new Error(`invalid repo name: ${repo}`);
    const data = await this.appRequest<{ token: string; expires_at: string; permissions?: Record<string, string> }>(
      "POST",
      `/app/installations/${this.creds.installationId}/access_tokens`,
      {
        repositories: [repoName],
        permissions: SCOPE_PERMISSIONS[scope],
      },
    );
    if (scope === "clone" && data.permissions?.contents === "write") {
      throw new Error("GitHub granted wider contents:write permission than requested for clone");
    }
    return { token: data.token, expiresAt: data.expires_at };
  }

  async listInstallations(): Promise<GitHubInstallation[]> {
    const rows = await this.appRequest<Array<{ id: number; account?: { login?: string } }>>("GET", "/app/installations");
    return rows.map((r) => ({ id: r.id, accountLogin: r.account?.login ?? "unknown" }));
  }

  async listRepos(): Promise<GitHubRepoSummary[]> {
    const data = await this.appRequest<{
      token: string;
    }>("POST", `/app/installations/${this.creds.installationId}/access_tokens`, {});
    const res = await this.fetchFn(`${this.apiBase}/installation/repositories?per_page=100`, {
      headers: {
        authorization: `Bearer ${data.token}`,
        accept: "application/vnd.github+json",
      },
    });
    if (!res.ok) throw new Error(`GET /installation/repositories returned ${res.status}`);
    const body = (await res.json()) as {
      repositories: Array<{ full_name: string; default_branch: string; private: boolean }>;
    };
    return body.repositories.map((r) => ({
      fullName: r.full_name,
      defaultBranch: r.default_branch,
      private: r.private,
    }));
  }

  async getFile(repo: string, filePath: string, ref = "main"): Promise<{ sha: string; content: string } | null> {
    const { status, data } = await this.repoRequest<{ sha: string; content: string; encoding: string }>(
      repo,
      "clone",
      "GET",
      `/repos/${repo}/contents/${filePath}?ref=${encodeURIComponent(ref)}`,
    );
    if (status === 404 || !data) return null;
    return { sha: data.sha, content: Buffer.from(data.content, "base64").toString("utf8") };
  }

  async getBlob(repo: string, blobSha: string): Promise<Uint8Array | null> {
    const { status, data } = await this.repoRequest<{ content: string }>(
      repo,
      "clone",
      "GET",
      `/repos/${repo}/git/blobs/${blobSha}`,
    );
    if (status === 404 || !data) return null;
    return new Uint8Array(Buffer.from(data.content, "base64"));
  }

  async getMainHead(repo: string): Promise<string> {
    const { data } = await this.repoRequest<{ object: { sha: string } }>(
      repo,
      "clone",
      "GET",
      `/repos/${repo}/git/ref/heads/main`,
    );
    return data.object.sha;
  }

  async pushChanges(params: {
    repo: string;
    branch: string;
    baseSha: string;
    message: string;
    changes: readonly GitFileChange[];
  }): Promise<{ headSha: string }> {
    for (const change of params.changes) {
      if (isGithubWorkflowPath(change.path)) {
        throw new Error(`refused github_files path in change set: ${change.path}`);
      }
    }

    const baseCommit = await this.repoRequest<{ tree: { sha: string } }>(
      params.repo,
      "push",
      "GET",
      `/repos/${params.repo}/git/commits/${params.baseSha}`,
    );

    const treeItems: Array<Record<string, unknown>> = [];
    for (const change of params.changes) {
      if (change.mode === "deleted") {
        treeItems.push({ path: change.path, mode: "100644", type: "blob", sha: null });
      } else {
        const blob = await this.repoRequest<{ sha: string }>(
          params.repo,
          "push",
          "POST",
          `/repos/${params.repo}/git/blobs`,
          { content: change.contentBase64 ?? "", encoding: "base64" },
        );
        treeItems.push({ path: change.path, mode: change.mode, type: "blob", sha: blob.data.sha });
      }
    }

    const tree = await this.repoRequest<{ sha: string }>(
      params.repo,
      "push",
      "POST",
      `/repos/${params.repo}/git/trees`,
      { base_tree: baseCommit.data.tree.sha, tree: treeItems },
    );

    const digest = crypto
      .createHash("sha256")
      .update(JSON.stringify(params.changes.map((c) => [c.path, c.mode, c.contentBase64 ?? ""])))
      .digest("hex")
      .slice(0, 16);

    const commit = await this.repoRequest<{ sha: string }>(
      params.repo,
      "push",
      "POST",
      `/repos/${params.repo}/git/commits`,
      {
        message: `${params.message}\n\nFactory-Digest: ${digest}`,
        tree: tree.data.sha,
        parents: [params.baseSha],
      },
    );

    const refCheck = await this.repoRequest<{ object: { sha: string } }>(
      params.repo,
      "push",
      "GET",
      `/repos/${params.repo}/git/ref/heads/${params.branch}`,
    );
    if (refCheck.status === 404) {
      await this.repoRequest(params.repo, "push", "POST", `/repos/${params.repo}/git/refs`, {
        ref: `refs/heads/${params.branch}`,
        sha: commit.data.sha,
      });
    } else {
      await this.repoRequest(
        params.repo,
        "push",
        "PATCH",
        `/repos/${params.repo}/git/refs/heads/${params.branch}`,
        { sha: commit.data.sha, force: true },
      );
    }

    return { headSha: commit.data.sha };
  }

  async openOrUpdatePr(params: {
    repo: string;
    branch: string;
    baseBranch: string;
    title: string;
    body: string;
  }): Promise<GitPullRequest> {
    const owner = params.repo.split("/")[0]!;
    const existing = await this.repoRequest<Array<{
      number: number;
      html_url: string;
      head: { sha: string };
      state: "open" | "closed";
      merged_at: string | null;
      mergeable: boolean | null;
      mergeable_state?: string;
      title: string;
      body: string | null;
    }>>(
      params.repo,
      "pullRequests",
      "GET",
      `/repos/${params.repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${params.branch}`)}`,
    );
    const pr = existing.data[0];
    if (pr) {
      return {
        number: pr.number,
        url: pr.html_url,
        headSha: pr.head.sha,
        state: pr.merged_at ? "merged" : pr.state,
        mergeable: pr.mergeable,
        mergeableState: pr.mergeable_state ?? "unknown",
        title: pr.title,
        body: pr.body ?? "",
      };
    }

    const created = await this.repoRequest<{
      number: number;
      html_url: string;
      head: { sha: string };
      state: "open" | "closed";
      mergeable: boolean | null;
      mergeable_state?: string;
      title: string;
      body: string | null;
    }>(params.repo, "pullRequests", "POST", `/repos/${params.repo}/pulls`, {
      title: params.title,
      body: params.body,
      head: params.branch,
      base: params.baseBranch,
    });
    return {
      number: created.data.number,
      url: created.data.html_url,
      headSha: created.data.head.sha,
      state: created.data.state,
      mergeable: created.data.mergeable,
      mergeableState: created.data.mergeable_state ?? "unknown",
      title: created.data.title,
      body: created.data.body ?? "",
    };
  }

  async getCommitChecks(repo: string, sha: string): Promise<GitCheckSummary> {
    const { data } = await this.repoRequest<{
      check_runs: Array<{ status: string; conclusion: string | null; name: string; output?: { summary?: string } }>;
    }>(repo, "pullRequests", "GET", `/repos/${repo}/commits/${sha}/check-runs`);

    const runs = data?.check_runs ?? [];
    if (runs.length === 0) {
      return { state: "unknown", passed: 0, failed: 0, total: 0, failedLogTail: null };
    }
    let passed = 0;
    let failed = 0;
    let pending = 0;
    const failures: string[] = [];
    for (const r of runs) {
      if (r.status !== "completed") pending++;
      else if (r.conclusion === "success" || r.conclusion === "neutral" || r.conclusion === "skipped") passed++;
      else {
        failed++;
        failures.push(`${r.name}: ${r.conclusion ?? "failed"}${r.output?.summary ? ` — ${r.output.summary}` : ""}`);
      }
    }
    return {
      state: failed > 0 ? "failed" : pending > 0 ? "pending" : "green",
      passed,
      failed,
      total: runs.length,
      failedLogTail: failures.length > 0 ? failures.join("\n") : null,
    };
  }

  async getPrStatus(repo: string, prNumber: number): Promise<{
    pr: GitPullRequest;
    checks: GitCheckSummary;
    approvedReviews: number;
    changesRequested: boolean;
  }> {
    const { data } = await this.repoRequest<{
      number: number;
      html_url: string;
      head: { sha: string };
      state: "open" | "closed";
      merged: boolean;
      mergeable: boolean | null;
      mergeable_state?: string;
      title: string;
      body: string | null;
    }>(repo, "pullRequests", "GET", `/repos/${repo}/pulls/${prNumber}`);
    const checks = await this.getCommitChecks(repo, data.head.sha);
    const reviews = await this.repoRequest<Array<{ user?: { login?: string }; state: string }>>(
      repo,
      "pullRequests",
      "GET",
      `/repos/${repo}/pulls/${prNumber}/reviews`,
    );
    const latestByUser = new Map<string, string>();
    for (const rv of reviews.data ?? []) {
      const login = rv.user?.login ?? "unknown";
      if (rv.state === "APPROVED" || rv.state === "CHANGES_REQUESTED" || rv.state === "DISMISSED") {
        latestByUser.set(login, rv.state);
      }
    }
    const states = [...latestByUser.values()];
    return {
      pr: {
        number: data.number,
        url: data.html_url,
        headSha: data.head.sha,
        state: data.merged ? "merged" : data.state,
        mergeable: data.mergeable,
        mergeableState: data.mergeable_state ?? "unknown",
        title: data.title,
        body: data.body ?? "",
      },
      checks,
      approvedReviews: states.filter((s) => s === "APPROVED").length,
      changesRequested: states.some((s) => s === "CHANGES_REQUESTED"),
    };
  }

  async mergePr(repo: string, prNumber: number, headSha: string, commitTitle: string): Promise<{ sha: string }> {
    const { data } = await this.repoRequest<{ sha: string }>(
      repo,
      "pullRequests",
      "PUT",
      `/repos/${repo}/pulls/${prNumber}/merge`,
      { merge_method: "squash", sha: headSha, commit_title: commitTitle },
    );
    return { sha: data.sha };
  }

  async revertMerge(
    repo: string,
    params: { prNumber: number; mergeSha: string; reason: string },
  ): Promise<{ revertPrNumber: number; merged: boolean }> {
    const commit = await this.repoRequest<{ parents: Array<{ sha: string }>; tree: { sha: string } }>(
      repo,
      "push",
      "GET",
      `/repos/${repo}/git/commits/${params.mergeSha}`,
    );
    const parentSha = commit.data.parents[0]?.sha;
    if (!parentSha) throw new Error(`merge commit ${params.mergeSha} has no parent to revert to`);
    const parentCommit = await this.repoRequest<{ tree: { sha: string } }>(
      repo,
      "push",
      "GET",
      `/repos/${repo}/git/commits/${parentSha}`,
    );
    const revertBranch = `factory/revert-pr-${params.prNumber}`;
    const mainHead = await this.getMainHead(repo);
    const revertCommit = await this.repoRequest<{ sha: string }>(
      repo,
      "push",
      "POST",
      `/repos/${repo}/git/commits`,
      {
        message: `Revert PR #${params.prNumber}\n\n${params.reason}`,
        tree: parentCommit.data.tree.sha,
        parents: [mainHead],
      },
    );
    await this.repoRequest(repo, "push", "POST", `/repos/${repo}/git/refs`, {
      ref: `refs/heads/${revertBranch}`,
      sha: revertCommit.data.sha,
    });
    const pr = await this.openOrUpdatePr({
      repo,
      branch: revertBranch,
      baseBranch: "main",
      title: `Revert PR #${params.prNumber}`,
      body: `Automatic revert after post-merge checks failed on main.\n\nReason: ${params.reason}`,
    });
    await this.mergePr(repo, pr.number, pr.headSha, `Revert PR #${params.prNumber}`);
    return { revertPrNumber: pr.number, merged: true };
  }

  async createEvidenceRef(
    repo: string,
    turnId: string,
    files: readonly EvidenceUploadFile[],
    timestampIso: string,
  ): Promise<EvidenceUploadResult> {
    const treeEntries: Array<Record<string, unknown>> = [];
    const uploaded: EvidenceUploadResult["files"] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      const blob = await this.repoRequest<{ sha: string }>(repo, "push", "POST", `/repos/${repo}/git/blobs`, {
        content: Buffer.from(f.bytes).toString("base64"),
        encoding: "base64",
      });
      const fileName = `${i + 1}.png`;
      treeEntries.push({ path: fileName, mode: "100644", type: "blob", sha: blob.data.sha });
      uploaded.push({
        name: f.name,
        blobSha: blob.data.sha,
        sha256: f.sha256,
        sizeBytes: f.bytes.byteLength,
        width: f.width,
        height: f.height,
        caption: f.caption,
      });
    }
    const tree = await this.repoRequest<{ sha: string }>(repo, "push", "POST", `/repos/${repo}/git/trees`, {
      tree: treeEntries,
    });
    const commit = await this.repoRequest<{ sha: string }>(repo, "push", "POST", `/repos/${repo}/git/commits`, {
      message: `Evidence screenshots for turn ${turnId}`,
      tree: tree.data.sha,
      parents: [],
      author: { name: "software-factory[bot]", email: "factory-bot@users.noreply.github.com", date: timestampIso },
      committer: { name: "software-factory[bot]", email: "factory-bot@users.noreply.github.com", date: timestampIso },
    });
    const ref = `refs/factory/evidence/${turnId}/${commit.data.sha}`;
    await this.repoRequest(repo, "push", "POST", `/repos/${repo}/git/refs`, {
      ref,
      sha: commit.data.sha,
    });
    return { ref, commitSha: commit.data.sha, files: uploaded };
  }

  async listIssuesWithLabel(
    repo: string,
    label: string,
    etag?: string,
  ): Promise<{ issues: GitIssue[]; etag?: string; notModified: boolean }> {
    const res = await this.repoRequest<Array<{
      number: number;
      title: string;
      body: string | null;
      html_url: string;
      state: "open" | "closed";
      labels: Array<{ name: string }>;
      user?: { login?: string };
      updated_at: string;
      pull_request?: unknown;
    }>>(
      repo,
      "clone",
      "GET",
      `/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=50`,
      undefined,
      etag ? { "If-None-Match": etag } : {},
    );
    if (res.status === 304) return { issues: [], etag, notModified: true };
    const issues = (res.data ?? [])
      .filter((i) => !i.pull_request)
      .map((i): GitIssue => ({
        number: i.number,
        title: i.title,
        body: i.body ?? "",
        url: i.html_url,
        state: i.state,
        labels: i.labels.map((l) => l.name),
        authorLogin: i.user?.login ?? "unknown",
        updatedAt: i.updated_at,
      }));
    return { issues, etag: res.headers.get("etag") ?? undefined, notModified: false };
  }

  async getIssue(repo: string, issueNumber: number): Promise<GitIssue | null> {
    const res = await this.repoRequest<{
      number: number;
      title: string;
      body: string | null;
      html_url: string;
      state: "open" | "closed";
      labels: Array<{ name: string }>;
      user?: { login?: string };
      updated_at: string;
    }>(repo, "clone", "GET", `/repos/${repo}/issues/${issueNumber}`);
    if (res.status === 404 || !res.data) return null;
    const i = res.data;
    return {
      number: i.number,
      title: i.title,
      body: i.body ?? "",
      url: i.html_url,
      state: i.state,
      labels: i.labels.map((l) => l.name),
      authorLogin: i.user?.login ?? "unknown",
      updatedAt: i.updated_at,
    };
  }

  async listIssueComments(repo: string, issueNumber: number, sinceIso?: string): Promise<GitIssueComment[]> {
    const qs = sinceIso ? `?since=${encodeURIComponent(sinceIso)}&per_page=100` : "?per_page=100";
    const { data } = await this.repoRequest<Array<{
      id: number;
      body: string;
      user?: { login?: string; type?: string };
      created_at: string;
    }>>(repo, "clone", "GET", `/repos/${repo}/issues/${issueNumber}/comments${qs}`);
    return (data ?? []).map((c) => ({
      id: c.id,
      body: c.body,
      authorLogin: c.user?.login ?? "unknown",
      authorType: c.user?.type ?? "User",
      createdAt: c.created_at,
    }));
  }

  async postIssueComment(repo: string, issueNumber: number, body: string): Promise<void> {
    await this.repoRequest(repo, "pullRequests", "POST", `/repos/${repo}/issues/${issueNumber}/comments`, { body });
  }

  async addIssueLabel(repo: string, issueNumber: number, label: string): Promise<void> {
    await this.repoRequest(repo, "pullRequests", "POST", `/repos/${repo}/issues/${issueNumber}/labels`, {
      labels: [label],
    });
  }

  async closeIssue(repo: string, issueNumber: number): Promise<void> {
    await this.repoRequest(repo, "pullRequests", "PATCH", `/repos/${repo}/issues/${issueNumber}`, {
      state: "closed",
    });
  }

  verifyWebhook(rawBody: string, signatureHeader: string | null, secret: string): boolean {
    return verifyGithubWebhookSignature(rawBody, signatureHeader, secret);
  }
}
