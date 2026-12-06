import { providerError, unavailable } from "../http.ts";
import { userSecret } from "./integrations.ts";

/** Pushes the current project files as one commit to a GitHub repository (creates it if needed). */
export async function syncToGitHub(userId: string, opts: { repo: string; files: Record<string, string>; message: string; createPrivate: boolean }) {
  const s = await userSecret(userId, "github");
  if (!s) throw unavailable("Connect GitHub (fine-grained token with Contents read/write) in Settings → Integrations.");
  const gh = async (path: string, init: RequestInit = {}, allow404 = false) => {
    const res = await fetch(`https://api.github.com${path}`, {
      ...init, headers: { authorization: `Bearer ${s.secret.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" },
      signal: AbortSignal.timeout(30000),
    });
    if (allow404 && (res.status === 404 || res.status === 409)) return null;
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw providerError("GitHub", res.status, json?.message);
    return json;
  };
  const me = await gh("/user");
  const [owner, name] = opts.repo.includes("/") ? opts.repo.split("/") : [me.login, opts.repo];
  let repo = await gh(`/repos/${owner}/${name}`, {}, true);
  if (!repo) {
    if (owner !== me.login) throw providerError("GitHub", 404, "repository not found");
    repo = await gh("/user/repos", { method: "POST", body: JSON.stringify({ name, private: opts.createPrivate, auto_init: true }) });
  }
  const branch = repo.default_branch ?? "main";
  const ref = await gh(`/repos/${owner}/${name}/git/ref/heads/${branch}`, {}, true);
  const parent = ref?.object?.sha ?? null;
  if (opts.createPrivate && repo.private !== true) throw providerError("GitHub", 403, "Choose a private repository to sync your project.");
  const base = parent ? (await gh(`/repos/${owner}/${name}/git/commits/${parent}`)).tree.sha : undefined;
  const tree = await gh(`/repos/${owner}/${name}/git/trees`, {
    method: "POST", body: JSON.stringify({ base_tree: base, tree: Object.entries(opts.files).map(([path, content]) => ({ path, mode: "100644", type: "blob", content })) }),
  });
  const commit = await gh(`/repos/${owner}/${name}/git/commits`, { method: "POST", body: JSON.stringify({ message: opts.message, tree: tree.sha, parents: parent ? [parent] : [] }) });
  if (parent) await gh(`/repos/${owner}/${name}/git/refs/heads/${branch}`, { method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }) });
  else await gh(`/repos/${owner}/${name}/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }) });
  return { url: `${repo.html_url}/commit/${commit.sha}`, repo: `${owner}/${name}`, sha: commit.sha };
}
