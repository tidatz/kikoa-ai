import { refreshSession } from "@netlify/identity";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) { super(message); }
}

async function raw(path: string, init: RequestInit = {}, retry = true): Promise<any> {
  const res = await fetch(`/api${path}`, {
    ...init, credentials: "same-origin",
    headers: { ...(init.body && !(init.body instanceof FormData) ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
  if (res.status === 401 && retry) {
    const t = await refreshSession().catch(() => null);
    if (t) return raw(path, init, false);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok) {
    const e = json?.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? `Request failed (${res.status})`, e.details);
  }
  return json.data;
}

const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));

export const api = {
  get: <T = any>(p: string, signal?: AbortSignal) => raw(p, { signal }) as Promise<T>,
  post: <T = any>(p: string, body?: unknown, opts: { idempotent?: boolean | string } = {}) =>
    raw(p, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: opts.idempotent ? { "idempotency-key": typeof opts.idempotent === "string" ? opts.idempotent : newKey() } : {} }) as Promise<T>,
  put: <T = any>(p: string, body: unknown) => raw(p, { method: "PUT", body: JSON.stringify(body) }) as Promise<T>,
  patch: <T = any>(p: string, body: unknown) => raw(p, { method: "PATCH", body: JSON.stringify(body) }) as Promise<T>,
  del: <T = any>(p: string, body?: unknown) => raw(p, { method: "DELETE", body: body === undefined ? undefined : JSON.stringify(body) }) as Promise<T>,
  upload: (file: File, relativeName?: string) => {
    const f = new FormData();
    f.append("file", file, file.name.split("/").at(-1) ?? file.name);
    if (relativeName) f.append("relativePath", relativeName);
    return raw("/uploads", { method: "POST", body: f });
  },
};

export const tzs = (n: number) => `TZS ${n.toLocaleString("en-US")}`;
export const ago = (d?: string | Date | null) => {
  if (!d) return "—";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};
export const fmtDate = (d?: string | Date | null) => (d ? new Date(d).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—");
