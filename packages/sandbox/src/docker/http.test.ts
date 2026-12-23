import { describe, expect, it } from "vitest";
import { buildSingleFileTar, DockerStreamDemuxer, extractSingleFileTar } from "./http.js";

describe("Docker helpers", () => {
  it("round-trips a single file through POSIX tar format", () => {
    const content = Buffer.from("hello from factory sandbox\n", "utf8");
    const tar = buildSingleFileTar("/opt/factory/bin/driver.mjs", content);
    const extracted = extractSingleFileTar(tar);
    expect(Buffer.from(extracted).toString("utf8")).toBe("hello from factory sandbox\n");
  });

  it("demultiplexes split stdout and stderr frames across chunk boundaries", () => {
    const out: Array<[string, string]> = [];
    const demux = new DockerStreamDemuxer((s, chunk) => out.push([s, chunk]));

    const frame = (type: number, text: string) => {
      const payload = Buffer.from(text, "utf8");
      const header = Buffer.alloc(8);
      header[0] = type;
      header.writeUInt32BE(payload.byteLength, 4);
      return Buffer.concat([header, payload]);
    };

    const combined = Buffer.concat([frame(1, "stdout line\n"), frame(2, "stderr line\n")]);
    demux.push(combined.subarray(0, 5));
    demux.push(combined.subarray(5, 19));
    demux.push(combined.subarray(19));
    demux.flush();

    expect(out).toEqual([
      ["stdout", "stdout line\n"],
      ["stderr", "stderr line\n"],
    ]);
  });
});
