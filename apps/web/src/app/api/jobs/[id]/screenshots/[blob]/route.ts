import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { reencodePng } from "@factory/git-host";
import { getServices, loadGitHubAdapter } from "@/services";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; blob: string }> },
): Promise<Response> {
  const { id, blob } = await context.params;
  const s = getServices();

  const job = s.fdb.sqlite.prepare("SELECT repo FROM jobs WHERE id = ?").get(id) as { repo: string } | undefined;
  if (!job) return NextResponse.json({ error: "job_not_found" }, { status: 404 });

  const attempts = s.fdb.sqlite
    .prepare("SELECT evidence_json FROM attempts WHERE job_id = ? AND evidence_json IS NOT NULL")
    .all(id) as Array<{ evidence_json: string }>;

  let matched: { blobSha: string; sha256: string } | null = null;
  for (const a of attempts) {
    const ev = JSON.parse(a.evidence_json) as {
      stored?: Array<{ blobSha: string; sha256: string }>;
    };
    const found = ev.stored?.find((f) => f.blobSha === blob);
    if (found) {
      matched = found;
      break;
    }
  }
  if (!matched) {
    return NextResponse.json({ error: "evidence_not_found" }, { status: 404 });
  }

  const gh = loadGitHubAdapter();
  if (!gh) {
    return NextResponse.json({ error: "github_not_configured" }, { status: 503 });
  }
  const bytes = await gh.getBlob(job.repo, matched.blobSha);
  if (!bytes) {
    return NextResponse.json({ error: "blob_missing" }, { status: 404 });
  }

  const digest = crypto.createHash("sha256").update(bytes).digest("hex");
  if (digest !== matched.sha256) {
    return NextResponse.json({ error: "integrity_mismatch" }, { status: 422 });
  }

  try {
    const clean = reencodePng(bytes);
    return new Response(Buffer.from(clean.bytes), {
      status: 200,
      headers: {
        "content-type": "image/png",
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=3600",
      },
    });
  } catch {
    return NextResponse.json({ error: "invalid_png" }, { status: 422 });
  }
}
