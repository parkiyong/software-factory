import crypto from "node:crypto";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { verifyGithubWebhookSignature } from "./github/app.js";
import { reencodePng } from "./github/png.js";
import { fingerprintSecret, isGithubWorkflowPath, sanitizePrText, scanSecrets } from "./github/policy.js";

function makeMinimalPng(extraText?: string): Buffer {
  const crc32 = (b: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) {
      c ^= b[i]!;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.byteLength, 0);
    const t = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.from([0, 255, 0, 0, 255]); // 1 filter byte + 4 bytes pixel
  const parts = [sig, chunk("IHDR", ihdr)];
  if (extraText) parts.push(chunk("tEXt", Buffer.from(`Comment\0${extraText}`, "ascii")));
  parts.push(chunk("IDAT", zlib.deflateSync(raw)));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat([...parts, Buffer.from("TRAILING_EVIL_BYTES")]);
}

describe("@factory/git-host", () => {
  it("blocks obfuscated .github paths", () => {
    expect(isGithubWorkflowPath(".github/workflows/ci.yml")).toBe(true);
    expect(isGithubWorkflowPath(".GitHub/CODEOWNERS")).toBe(true);
    expect(isGithubWorkflowPath(".gi\u200bthub/actions/run.yml")).toBe(true);
    expect(isGithubWorkflowPath("src/.github/keep.ts")).toBe(false);
    expect(isGithubWorkflowPath("README.md")).toBe(false);
  });

  it("scans patterns, literals, and fingerprints without leaking values", () => {
    const token = "my-custom-secret-token-999";
    const fp = fingerprintSecret("login_cred", token);
    const hits = scanSecrets(
      `oops ${token} and sk-ant-api03-12345678901234567890`,
      [],
      [fp],
    );
    expect(hits).toContain("login_cred");
    expect(hits).toContain("anthropic_key");
  });

  it("neutralizes mentions and auto-closing issue keywords in PR bodies", () => {
    const { title, body } = sanitizePrText("Fix bug\nCo-authored-by: evil", "Fixes #12 cc @alice");
    expect(title).not.toContain("\n");
    expect(body).toContain("@\u200balice");
    expect(body).toContain("Fixes\u200b #12");
  });

  it("re-encodes PNG stripping tEXt metadata and trailing bytes", () => {
    const dirty = makeMinimalPng("secret=hidden");
    const clean = reencodePng(dirty);
    expect(clean.width).toBe(1);
    expect(clean.height).toBe(1);
    const cleanStr = Buffer.from(clean.bytes).toString("latin1");
    expect(cleanStr).not.toContain("secret=hidden");
    expect(cleanStr).not.toContain("TRAILING_EVIL_BYTES");
  });

  it("verifies GitHub HMAC-SHA256 webhook signatures in constant time", () => {
    const body = JSON.stringify({ action: "labeled" });
    const secret = "whsec_test";
    const sig = `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
    expect(verifyGithubWebhookSignature(body, sig, secret)).toBe(true);
    expect(verifyGithubWebhookSignature(body, "sha256=deadbeef", secret)).toBe(false);
  });
});
