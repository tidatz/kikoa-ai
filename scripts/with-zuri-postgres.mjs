import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

// Starts an isolated local PostgreSQL cluster, runs a command and tears it down.
// Never consumes DATABASE_URL or any cloud credentials.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const toolsDir = path.resolve(process.env.ZURI_TEST_TOOLS_DIR ?? path.join(root, "tests/fixtures/zuri-tools"));
const toolRequire = createRequire(path.join(toolsDir, "package.json"));
const { initdb, postgres } = await import(pathToFileURL(toolRequire.resolve("@embedded-postgres/linux-x64")).href);
const pg = toolRequire("pg");
const args = process.argv.slice(2).filter((s, i) => !(i === 0 && s === "--"));
if (!args.length) throw new Error("Usage: node scripts/with-zuri-postgres.mjs -- command [args...]");

const parent = path.resolve(process.env.ZURI_TEST_TMP_DIR ?? tmpdir());
await mkdir(parent, { recursive: true });
const runDir = await mkdtemp(path.join(parent, "kikoa-zuri-"));
const dataDir = path.join(runDir, "postgres");
const init = spawnSync(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--no-locale", "-E", "UTF8"], {
  encoding: "utf8", env: { ...process.env, TMPDIR: runDir },
});
if (init.status !== 0) {
  await rm(runDir, { recursive: true, force: true });
  throw new Error(init.stdout + init.stderr);
}
// Unix sockets are not needed, and are prohibited in some restricted runners.
const port = Number(process.env.ZURI_TEST_POSTGRES_PORT ?? "55414");
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid local PostgreSQL port");
const server = spawn(postgres, ["-D", dataDir, "-h", "127.0.0.1", "-p", String(port), "-k", "",
  "-c", "max_connections=30", "-c", "timezone=UTC"], { stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", b => { logs += b; });
server.stderr.on("data", b => { logs += b; });
let code = 1;
try {
  for (let attempt = 0; ; attempt++) {
    const setup = new pg.Client({ host: "127.0.0.1", port, user: "postgres", database: "postgres" });
    try {
      await setup.connect();
      const identity = await setup.query("show data_directory");
      if (path.resolve(identity.rows[0].data_directory) !== path.resolve(dataDir)) {
        throw new Error("Refusing a PostgreSQL server not started by this local test runner");
      }
      await setup.query("CREATE DATABASE zuri_regression");
      await setup.end();
      break;
    } catch (error) {
      await setup.end().catch(() => {});
      if (attempt >= 49 || server.exitCode !== null) throw new Error("Local Postgres startup failed: " + error + "\n" + logs);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  const url = `postgresql://postgres@127.0.0.1:${port}/zuri_regression`;
  const child = spawn(args[0], args.slice(1), { stdio: "inherit", env: { ...process.env,
    ZURI_TEST_DATABASE_URL: url, ZURI_TEST_TOOLS_DIR: toolsDir, TMPDIR: runDir,
  } });
  code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0)));
  });
} finally {
  server.kill("SIGINT");
  await new Promise(resolve => server.exitCode !== null ? resolve() : server.once("exit", resolve));
  if (code !== 0) console.error(logs.slice(-5000));
  await rm(runDir, { recursive: true, force: true });
}
process.exitCode = code;
