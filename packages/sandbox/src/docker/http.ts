import http from "node:http";
import path from "node:path";

export class DockerApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly method: string,
    public readonly urlPath: string,
    public readonly body: string,
  ) {
    super(`Docker API ${method} ${urlPath} failed (${statusCode}): ${body.slice(0, 400)}`);
    this.name = "DockerApiError";
  }
}

export interface DockerConnectionConfig {
  socketPath?: string;
  host?: string;
  port?: number;
}

export function dockerConfigFromEnv(env: Record<string, string | undefined> = process.env): DockerConnectionConfig {
  const host = env.DOCKER_HOST;
  if (host && host.startsWith("tcp://")) {
    const parsed = new URL(host.replace("tcp://", "http://"));
    return { host: parsed.hostname, port: Number(parsed.port || 2375) };
  }
  if (host && host.startsWith("unix://")) {
    return { socketPath: host.slice("unix://".length) };
  }
  return { socketPath: "/var/run/docker.sock" };
}

export class DockerHttpClient {
  constructor(private readonly config: DockerConnectionConfig = dockerConfigFromEnv()) {}

  private requestOpts(method: string, urlPath: string, headers: http.OutgoingHttpHeaders = {}): http.RequestOptions {
    if (this.config.host) {
      return {
        hostname: this.config.host,
        port: this.config.port ?? 2375,
        path: urlPath,
        method,
        headers,
      };
    }
    return {
      socketPath: this.config.socketPath ?? "/var/run/docker.sock",
      path: urlPath,
      method,
      headers,
    };
  }

  async request(
    method: string,
    urlPath: string,
    opts: { body?: Buffer | string; contentType?: string; signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<{ statusCode: number; body: Buffer }> {
    const headers: http.OutgoingHttpHeaders = {};
    let payload: Buffer | undefined;
    if (opts.body !== undefined) {
      payload = typeof opts.body === "string" ? Buffer.from(opts.body, "utf8") : opts.body;
      headers["Content-Type"] = opts.contentType ?? "application/json";
      headers["Content-Length"] = String(payload.byteLength);
    }

    return new Promise((resolve, reject) => {
      const req = http.request(this.requestOpts(method, urlPath, headers), (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const status = res.statusCode ?? 0;
          if (status >= 400) {
            reject(new DockerApiError(status, method, urlPath, buf.toString("utf8")));
            return;
          }
          resolve({ statusCode: status, body: buf });
        });
      });

      const timeout = opts.timeoutMs ? setTimeout(() => req.destroy(new Error(`Docker request timed out: ${method} ${urlPath}`)), opts.timeoutMs) : undefined;
      const cleanup = () => {
        if (timeout) clearTimeout(timeout);
      };
      if (opts.signal) {
        opts.signal.addEventListener("abort", () => req.destroy(new Error("aborted")), { once: true });
      }
      req.on("error", (err) => {
        cleanup();
        reject(err);
      });
      req.on("close", cleanup);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async json<T>(
    method: string,
    urlPath: string,
    body?: unknown,
    opts: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    const res = await this.request(method, urlPath, {
      body: body === undefined ? undefined : JSON.stringify(body),
      contentType: "application/json",
      signal: opts.signal,
      timeoutMs: opts.timeoutMs ?? 30_000,
    });
    if (res.body.length === 0) return undefined as T;
    return JSON.parse(res.body.toString("utf8")) as T;
  }

  async streamExec(
    execId: string,
    onData: (stream: "stdout" | "stderr", text: string) => void,
    opts: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<void> {
    const payload = Buffer.from(JSON.stringify({ Detach: false, Tty: false }), "utf8");
    const reqOpts = this.requestOpts("POST", `/exec/${encodeURIComponent(execId)}/start`, {
      "Content-Type": "application/json",
      "Content-Length": String(payload.byteLength),
    });

    await new Promise<void>((resolve, reject) => {
      const req = http.request(reqOpts, (res) => {
        if ((res.statusCode ?? 0) >= 400) {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            reject(
              new DockerApiError(
                res.statusCode ?? 500,
                "POST",
                `/exec/${execId}/start`,
                Buffer.concat(chunks).toString("utf8"),
              ),
            ),
          );
          return;
        }
        const demux = new DockerStreamDemuxer(onData);
        res.on("data", (chunk: Buffer) => demux.push(chunk));
        res.on("end", () => {
          demux.flush();
          resolve();
        });
        res.on("error", reject);
      });

      const timeout = opts.timeoutMs
        ? setTimeout(() => req.destroy(new Error(`Docker exec timed out after ${opts.timeoutMs}ms`)), opts.timeoutMs)
        : undefined;
      const cleanup = () => {
        if (timeout) clearTimeout(timeout);
      };
      if (opts.signal) {
        opts.signal.addEventListener("abort", () => req.destroy(new Error("aborted")), { once: true });
      }
      req.on("error", (err) => {
        cleanup();
        reject(err);
      });
      req.on("close", cleanup);
      req.write(payload);
      req.end();
    });
  }
}

/** Demultiplexes Docker's 8-byte framed stdout (1) / stderr (2) stream. */
export class DockerStreamDemuxer {
  private buf: Buffer = Buffer.alloc(0);

  constructor(private readonly onData: (stream: "stdout" | "stderr", chunk: string) => void) {}

  push(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 8) {
      const streamType = this.buf[0];
      const frameLen = this.buf.readUInt32BE(4);
      if (this.buf.length < 8 + frameLen) break;
      const payload = this.buf.subarray(8, 8 + frameLen);
      this.buf = this.buf.subarray(8 + frameLen);
      const stream: "stdout" | "stderr" = streamType === 2 ? "stderr" : "stdout";
      this.onData(stream, payload.toString("utf8"));
    }
  }

  flush(): void {
    if (this.buf.length > 0) {
      this.onData("stdout", this.buf.toString("utf8"));
      this.buf = Buffer.alloc(0);
    }
  }
}

/** Builds a minimal single-file POSIX ustar tar archive in memory for Docker's /archive API. */
export function buildSingleFileTar(filePath: string, data: Uint8Array, mode = 0o644): Buffer {
  const name = path.posix.basename(filePath);
  const header = Buffer.alloc(512, 0);
  const writeString = (offset: number, length: number, value: string) => {
    Buffer.from(value, "utf8").subarray(0, length).copy(header, offset);
  };
  const writeOctal = (offset: number, length: number, value: number) => {
    const str = value.toString(8).padStart(length - 1, "0") + "\0";
    writeString(offset, length, str);
  };

  writeString(0, 100, name);
  writeOctal(100, 8, mode);
  writeOctal(108, 8, 0);
  writeOctal(116, 8, 0);
  writeOctal(124, 12, data.byteLength);
  writeOctal(136, 12, Math.floor(Date.now() / 1000));
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header[156] = "0".charCodeAt(0); // regular file
  writeString(257, 6, "ustar\0");
  writeString(263, 2, "00");

  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i] ?? 0;
  const chk = sum.toString(8).padStart(6, "0") + "\0 ";
  writeString(148, 8, chk);

  const body = Buffer.from(data);
  const padLen = (512 - (body.byteLength % 512)) % 512;
  const eof = Buffer.alloc(1024, 0);
  return Buffer.concat([header, body, Buffer.alloc(padLen, 0), eof]);
}

/** Extracts the first regular file from a Docker /archive tar buffer. */
export function extractSingleFileTar(tar: Uint8Array): Uint8Array {
  const buf = Buffer.from(tar);
  if (buf.length < 512) throw new Error("tar archive is truncated");
  const sizeOct = buf.subarray(124, 136).toString("ascii").replace(/\0/g, "").trim();
  const size = sizeOct ? Number.parseInt(sizeOct, 8) : 0;
  if (!Number.isFinite(size) || size < 0 || 512 + size > buf.length) {
    throw new Error("invalid file size in tar archive");
  }
  return buf.subarray(512, 512 + size);
}
