import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

function walkPackageJson(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next" || entry.name === "dist" || entry.name === ".git") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkPackageJson(full, acc);
    } else if (entry.name === "package.json") {
      acc.push(full);
    }
  }
  return acc;
}

describe("repository hygiene", () => {
  it("pins every dependency version exactly without ^ or ~ ranges", () => {
    const files = walkPackageJson(ROOT);
    expect(files.length).toBeGreaterThanOrEqual(13);

    const violations: string[] = [];
    for (const file of files) {
      const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
        const deps = pkg[field] as Record<string, string> | undefined;
        if (!deps) continue;
        for (const [name, version] of Object.entries(deps)) {
          if (version.startsWith("^") || version.startsWith("~") || version === "*" || version === "latest") {
            violations.push(`${path.relative(ROOT, file)} -> ${field}.${name}: "${version}"`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps internal markdown links valid across root and docs", () => {
    const docs = ["README.md", "prd.md", "docs/architecture.md", "docs/web-design.md"];
    const broken: string[] = [];
    const linkRe = /\]\(([^)#]+)(?:#[^)]*)?\)/g;

    for (const rel of docs) {
      const full = path.join(ROOT, rel);
      const text = fs.readFileSync(full, "utf8");
      for (const match of text.matchAll(linkRe)) {
        const target = match[1];
        if (!target || target.startsWith("http://") || target.startsWith("https://") || target.startsWith("mailto:")) {
          continue;
        }
        const resolved = path.resolve(path.dirname(full), target);
        if (!fs.existsSync(resolved)) {
          broken.push(`${rel} -> ${target}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });
});
