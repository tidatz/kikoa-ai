import { platformSecret } from "./integrations.ts";
import { unavailable } from "../http.ts";

/**
 * Sandbox adapter. Customer code is untrusted: it only ever runs inside an isolated
 * Firecracker microVM from the configured provider, never on the KIKOA server, and no
 * KIKOA secrets are passed into it. Current provider: Vercel Sandbox.
 */
export interface SandboxRunResult { exitCode: number; stdout: string; stderr: string; durationMs: number }

export interface SandboxAdapter {
  id: string;
  run(opts: { files: Record<string, string>; commands: { cmd: string; args: string[] }[]; timeoutMs: number }): Promise<SandboxRunResult[]>;
  startPreview(opts: { files: Record<string, string>; install: boolean; port: number; timeoutMs: number }): Promise<{ url: string; sandboxName: string }>;
  collect(opts: { files: Record<string, string>; build: { cmd: string; args: string[] }[]; outDir: string; timeoutMs: number }): Promise<{ results: SandboxRunResult[]; artifact: Record<string, string> | null }>;
}

async function creds() {
  const { VERCEL_SANDBOX_TOKEN:token, VERCEL_SANDBOX_TEAM_ID:teamId, VERCEL_SANDBOX_PROJECT_ID:projectId } = process.env;
  if (token && teamId && projectId) return { token, teamId, projectId };
  const s = (await platformSecret("vercel_sandbox"))?.secret;
  if (!s?.token || !s.teamId || !s.projectId) return null;
  return { token:s.token, teamId:s.teamId, projectId:s.projectId };
}

export async function sandboxStatus() {
  // This reports credential readiness only. It does not start a sandbox or spend credits.
  const c = await creds().catch(() => null);
  return { provider:"vercel", configured:!!c };
}

const MAX_LOG = 20000;
const trim = (s: string) => (s.length > MAX_LOG ? `${s.slice(0, 2000)}\n…\n${s.slice(-MAX_LOG + 2000)}` : s);

async function boot(timeoutMs: number, ports: number[] = []) {
  const c = await creds();
  if (!c) throw unavailable("The remote sandbox is not configured. A Super Admin must connect Vercel Sandbox credentials in Admin → Integrations.");
  // Keep planning and static builds independent of the optional remote Sandbox SDK.
  // Netlify's worker loads this module for every job, but only sandbox jobs need the SDK.
  const { Sandbox } = await import("@vercel/sandbox").catch(() => {
    throw unavailable("The remote sandbox could not start on this deployment.");
  });
  return Sandbox.create({ ...c, timeout: timeoutMs, ports, resources: { vcpus: 2 } } as any);
}

async function writeAll(sb: any, files: Record<string, string>) {
  await sb.writeFiles(Object.entries(files).map(([path, content]) => ({ path, content: Buffer.from(content) })));
}

async function exec(sb: any, cmd: string, args: string[]): Promise<SandboxRunResult> {
  const t = Date.now();
  const r = await sb.runCommand({ cmd, args });
  return { exitCode: r.exitCode, stdout: trim(await r.stdout()), stderr: trim(await r.stderr()), durationMs: Date.now() - t };
}

export const vercelSandbox: SandboxAdapter = {
  id: "vercel",
  async run({ files, commands, timeoutMs }) {
    const sb: any = await boot(timeoutMs);
    try {
      await writeAll(sb, files);
      const out: SandboxRunResult[] = [];
      for (const c of commands) {
        const r = await exec(sb, c.cmd, c.args);
        out.push(r);
        if (r.exitCode !== 0) break;
      }
      return out;
    } finally { await sb.stop().catch(() => {}); }
  },
  async startPreview({ files, install, port, timeoutMs }) {
    const sb: any = await boot(timeoutMs, [port]);
    await writeAll(sb, files);
    if (install) {
      const r = await exec(sb, "npm", ["install", "--no-audit", "--no-fund"]);
      if (r.exitCode !== 0) { await sb.stop().catch(() => {}); throw new Error(`npm install failed:\n${r.stderr.slice(-2000)}`); }
    }
    await sb.runCommand({ cmd: "npm", args: ["run", "dev", "--", "--host", "0.0.0.0", "--port", String(port)], detached: true });
    return { url: sb.domain(port), sandboxName: sb.name };
  },
  async collect({ files, build, outDir, timeoutMs }) {
    const sb: any = await boot(timeoutMs);
    try {
      await writeAll(sb, files);
      const results: SandboxRunResult[] = [];
      for (const c of build) {
        const r = await exec(sb, c.cmd, c.args);
        results.push(r);
        if (r.exitCode !== 0) return { results, artifact: null };
      }
      const list = await exec(sb, "find", [outDir, "-type", "f"]);
      const artifact: Record<string, string> = {};
      for (const p of list.stdout.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 300)) {
        const buf = await sb.readFileToBuffer({ path: p });
        if (buf) artifact[p.replace(new RegExp(`^\\.?/?${outDir}/`), "")] = buf.toString("base64");
      }
      return { results, artifact };
    } finally { await sb.stop().catch(() => {}); }
  },
};

export const sandbox = (): SandboxAdapter => vercelSandbox;
