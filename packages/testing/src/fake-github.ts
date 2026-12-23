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
} from "@factory/git-host";
import { verifyGithubWebhookSignature } from "@factory/git-host";

export class FakeGitHubAdapter implements GitHostAdapter {
  public readonly kind = "github";
  public readonly issues = new Map<string, GitIssue>();
  public readonly comments = new Map<string, GitIssueComment[]>();
  public readonly prs = new Map<string, GitPullRequest>();
  public readonly checks = new Map<string, GitCheckSummary>();
  public readonly merges: Array<{ repo: string; prNumber: number; sha: string }> = [];
  public readonly reverts: Array<{ repo: string; prNumber: number; reason: string }> = [];
  public readonly files = new Map<string, string>();
  public readonly evidenceRefs: EvidenceUploadResult[] = [];
  public readonly closedIssues = new Set<string>();
  public readonly labelsAdded: Array<{ key: string; label: string }> = [];
  public failNextRevert = false;
  private nextPr = 10;
  private nextComment = 1;

  async mintToken(_repo: string, _scope: GitTokenScope) {
    return { token: "fake-gh-token", expiresAt: new Date(Date.now() + 3600_000).toISOString() };
  }
  async listInstallations(): Promise<GitHubInstallation[]> {
    return [{ id: 1, accountLogin: "acme" }];
  }
  async listRepos(): Promise<GitHubRepoSummary[]> {
    return [{ fullName: "acme/demo", defaultBranch: "main", private: true }];
  }
  async getFile(repo: string, filePath: string): Promise<{ sha: string; content: string } | null> {
    const content = this.files.get(`${repo}:${filePath}`);
    return content === undefined ? null : { sha: "sha-file-1", content };
  }
  async getBlob(): Promise<Uint8Array | null> {
    return null;
  }
  async getMainHead(): Promise<string> {
    return "base-main-sha-1111";
  }
  async pushChanges(params: { repo: string; branch: string; changes: readonly GitFileChange[] }) {
    return { headSha: `head-${params.branch}-${params.changes.length}` };
  }
  async openOrUpdatePr(params: {
    repo: string;
    branch: string;
    title: string;
    body: string;
  }): Promise<GitPullRequest> {
    const key = `${params.repo}:${params.branch}`;
    const existing = this.prs.get(key);
    if (existing) return existing;
    const pr: GitPullRequest = {
      number: this.nextPr++,
      url: `https://github.com/${params.repo}/pull/${this.nextPr - 1}`,
      headSha: `head-${params.branch}`,
      state: "open",
      mergeable: true,
      mergeableState: "clean",
      title: params.title,
      body: params.body,
    };
    this.prs.set(key, pr);
    this.checks.set(`${params.repo}:${pr.headSha}`, {
      state: "green",
      passed: 1,
      failed: 0,
      total: 1,
      failedLogTail: null,
    });
    return pr;
  }
  async getCommitChecks(repo: string, sha: string): Promise<GitCheckSummary> {
    return (
      this.checks.get(`${repo}:${sha}`) ?? {
        state: "green",
        passed: 1,
        failed: 0,
        total: 1,
        failedLogTail: null,
      }
    );
  }
  async getPrStatus(repo: string, prNumber: number) {
    const pr = [...this.prs.values()].find((p) => p.number === prNumber);
    if (!pr) throw new Error(`PR #${prNumber} not found`);
    return {
      pr,
      checks: await this.getCommitChecks(repo, pr.headSha),
      approvedReviews: 1,
      changesRequested: false,
    };
  }
  async mergePr(repo: string, prNumber: number, headSha: string): Promise<{ sha: string }> {
    const pr = [...this.prs.values()].find((p) => p.number === prNumber);
    if (pr) pr.state = "merged";
    const sha = `merge-sha-${prNumber}-${headSha.slice(0, 6)}`;
    this.merges.push({ repo, prNumber, sha });
    return { sha };
  }
  async revertMerge(repo: string, params: { prNumber: number; mergeSha: string; reason: string }) {
    if (this.failNextRevert) {
      this.failNextRevert = false;
      throw new Error("simulated revert conflict");
    }
    this.reverts.push({ repo, prNumber: params.prNumber, reason: params.reason });
    return { revertPrNumber: this.nextPr++, merged: true };
  }
  async createEvidenceRef(repo: string, turnId: string, files: readonly EvidenceUploadFile[]): Promise<EvidenceUploadResult> {
    const res: EvidenceUploadResult = {
      ref: `refs/factory/evidence/${turnId}/commit-ev`,
      commitSha: `commit-ev-${repo}`,
      files: files.map((f, i) => ({
        name: f.name,
        blobSha: `blob-${i}`,
        sha256: f.sha256,
        sizeBytes: f.bytes.byteLength,
        width: f.width,
        height: f.height,
        caption: f.caption,
      })),
    };
    this.evidenceRefs.push(res);
    return res;
  }
  async listIssuesWithLabel(repo: string, label: string) {
    const issues = [...this.issues.values()].filter(
      (i) => i.url.includes(`/${repo}/`) && i.state === "open" && i.labels.includes(label),
    );
    return { issues, etag: `"etag-${issues.length}"`, notModified: false };
  }
  async getIssue(repo: string, issueNumber: number): Promise<GitIssue | null> {
    return this.issues.get(`${repo}#${issueNumber}`) ?? null;
  }
  async listIssueComments(repo: string, issueNumber: number, sinceIso?: string): Promise<GitIssueComment[]> {
    const list = this.comments.get(`${repo}#${issueNumber}`) ?? [];
    if (!sinceIso) return list;
    return list.filter((c) => c.createdAt >= sinceIso);
  }
  async postIssueComment(repo: string, issueNumber: number, body: string): Promise<void> {
    const key = `${repo}#${issueNumber}`;
    const list = this.comments.get(key) ?? [];
    list.push({
      id: this.nextComment++,
      body,
      authorLogin: "software-factory[bot]",
      authorType: "Bot",
      createdAt: new Date().toISOString(),
    });
    this.comments.set(key, list);
  }
  async addIssueLabel(repo: string, issueNumber: number, label: string): Promise<void> {
    this.labelsAdded.push({ key: `${repo}#${issueNumber}`, label });
    const issue = this.issues.get(`${repo}#${issueNumber}`);
    if (issue && !issue.labels.includes(label)) issue.labels.push(label);
  }
  async closeIssue(repo: string, issueNumber: number): Promise<void> {
    this.closedIssues.add(`${repo}#${issueNumber}`);
    const issue = this.issues.get(`${repo}#${issueNumber}`);
    if (issue) issue.state = "closed";
  }
  verifyWebhook(rawBody: string, signatureHeader: string | null, secret: string): boolean {
    return verifyGithubWebhookSignature(rawBody, signatureHeader, secret);
  }
}
