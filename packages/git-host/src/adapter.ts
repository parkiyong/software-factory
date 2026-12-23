export type GitTokenScope = "clone" | "push" | "pullRequests";

export interface GitHubInstallation {
  id: number;
  accountLogin: string;
}

export interface GitHubRepoSummary {
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export interface GitFileChange {
  path: string;
  mode: "100644" | "100755" | "deleted";
  contentBase64?: string;
}

export interface GitPullRequest {
  number: number;
  url: string;
  headSha: string;
  state: "open" | "closed" | "merged";
  mergeable: boolean | null;
  mergeableState: string;
  title: string;
  body: string;
}

export interface GitCheckSummary {
  state: "pending" | "green" | "failed" | "unknown";
  passed: number;
  failed: number;
  total: number;
  failedLogTail: string | null;
}

export interface GitIssue {
  number: number;
  title: string;
  body: string;
  url: string;
  state: "open" | "closed";
  labels: string[];
  authorLogin: string;
  updatedAt: string;
}

export interface GitIssueComment {
  id: number;
  body: string;
  authorLogin: string;
  authorType: string;
  createdAt: string;
}

export interface EvidenceUploadFile {
  name: string;
  bytes: Uint8Array;
  sha256: string;
  width: number;
  height: number;
  caption: string;
}

export interface EvidenceUploadResult {
  ref: string;
  commitSha: string;
  files: Array<{
    name: string;
    blobSha: string;
    sha256: string;
    sizeBytes: number;
    width: number;
    height: number;
    caption: string;
  }>;
}

export interface GitHostAdapter {
  readonly kind: string;
  mintToken(repo: string, scope: GitTokenScope): Promise<{ token: string; expiresAt: string }>;
  listInstallations(): Promise<GitHubInstallation[]>;
  listRepos(): Promise<GitHubRepoSummary[]>;
  getFile(repo: string, filePath: string, ref?: string): Promise<{ sha: string; content: string } | null>;
  getBlob(repo: string, blobSha: string): Promise<Uint8Array | null>;
  getMainHead(repo: string): Promise<string>;
  pushChanges(params: {
    repo: string;
    branch: string;
    baseSha: string;
    message: string;
    changes: readonly GitFileChange[];
  }): Promise<{ headSha: string }>;
  openOrUpdatePr(params: {
    repo: string;
    branch: string;
    baseBranch: string;
    title: string;
    body: string;
  }): Promise<GitPullRequest>;
  getPrStatus(repo: string, prNumber: number): Promise<{
    pr: GitPullRequest;
    checks: GitCheckSummary;
    approvedReviews: number;
    changesRequested: boolean;
  }>;
  mergePr(repo: string, prNumber: number, headSha: string, commitTitle: string): Promise<{ sha: string }>;
  revertMerge(repo: string, params: { prNumber: number; mergeSha: string; reason: string }): Promise<{ revertPrNumber: number; merged: boolean }>;
  getCommitChecks(repo: string, sha: string): Promise<GitCheckSummary>;
  createEvidenceRef(repo: string, turnId: string, files: readonly EvidenceUploadFile[], timestampIso: string): Promise<EvidenceUploadResult>;
  listIssuesWithLabel(repo: string, label: string, etag?: string): Promise<{ issues: GitIssue[]; etag?: string; notModified: boolean }>;
  getIssue(repo: string, issueNumber: number): Promise<GitIssue | null>;
  listIssueComments(repo: string, issueNumber: number, sinceIso?: string): Promise<GitIssueComment[]>;
  postIssueComment(repo: string, issueNumber: number, body: string): Promise<void>;
  addIssueLabel(repo: string, issueNumber: number, label: string): Promise<void>;
  closeIssue(repo: string, issueNumber: number): Promise<void>;
  verifyWebhook(rawBody: string, signatureHeader: string | null, secret: string): boolean;
}
