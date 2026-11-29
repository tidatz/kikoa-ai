import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowRight, Paperclip, X, Loader2 } from "lucide-react";
import { api } from "../lib/api";
import { cx, useToast } from "./ui";

export type Ref = { key?: string; url?: string; label: string };

const PENDING = "kikoa:pending-prompt";
/** Keeps what a visitor typed while they sign up, so they never have to type it twice. */
export const pendingPrompt = {
  save: (t: string) => { try { localStorage.setItem(PENDING, t); } catch { /* storage unavailable */ } },
  peek: () => { try { return localStorage.getItem(PENDING); } catch { return null; } },
  take: () => { try { const t = localStorage.getItem(PENDING); localStorage.removeItem(PENDING); return t; } catch { return null; } },
};

/**
 * The single entry point of Kikoa: type what you want, press Start Building.
 * `canAttach` enables reference files (uploads need a signed-in user).
 */
export default function PromptBox({ initial = "", busy, canAttach, onSubmit, placeholder, footer, autoFocus, size = "lg" }: {
  initial?: string; busy?: boolean; canAttach?: boolean; autoFocus?: boolean; size?: "lg" | "md";
  placeholder?: string; footer?: React.ReactNode;
  onSubmit: (text: string, refs: Ref[]) => void;
}) {
  const [text, setText] = useState(initial);
  const [refs, setRefs] = useState<Ref[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const toast = useToast();
  useEffect(() => { if (initial) setText(initial); }, [initial]);
  useEffect(() => { if (autoFocus) areaRef.current?.focus(); }, [autoFocus]);

  const ready = text.trim().length >= 8 && !busy && !uploading;
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!ready) { areaRef.current?.focus(); return; }
    onSubmit(text.trim(), refs);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
  };
  const upload = async (files: FileList | null) => {
    if (!files) return;
    setUploading(true);
    for (const f of Array.from(files).slice(0, 6 - refs.length)) {
      try { const r = await api.upload(f); setRefs((x) => [...x, { key: r.key, label: r.name }]); } catch (err) { toast("bad", `${f.name}: ${(err as Error).message}`); }
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <form onSubmit={submit} className="prompt-shell rounded-[28px] bg-navy-950/70 backdrop-blur-md p-2.5">
      <label className="sr-only" htmlFor="kikoa-prompt">Describe what you want to build</label>
      <textarea id="kikoa-prompt" ref={areaRef} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} maxLength={8000}
        rows={size === "lg" ? 3 : 2} disabled={busy}
        placeholder={placeholder ?? "Describe the website or app you want…"}
        className={cx("w-full resize-none bg-transparent px-4 pt-3 text-white placeholder:text-subtle focus:outline-none leading-relaxed", size === "lg" ? "text-[17px] min-h-24" : "text-[15px] min-h-16")} />
      {refs.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-3 pb-1">
          {refs.map((r, i) => (
            <span key={i} className="inline-flex items-center gap-1 rounded-full bg-navy-800 px-2.5 py-1 text-[12px]">
              {r.label}<button type="button" aria-label={`Remove ${r.label}`} onClick={() => setRefs(refs.filter((_, j) => j !== i))}><X className="size-3" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2 pl-2">
        {canAttach && (
          <>
            <input ref={fileRef} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,image/gif,.txt,.md,.csv,.json,.html,application/pdf" onChange={(e) => upload(e.target.files)} />
            <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading || refs.length >= 6} title="Attach a reference image or document"
              className="size-10 grid place-items-center rounded-full text-muted hover:text-white hover:bg-navy-800 disabled:opacity-40">
              {uploading ? <Loader2 className="size-[18px] animate-spin" /> : <Paperclip className="size-[18px]" />}
            </button>
          </>
        )}
        <div className="flex-1 min-w-0 text-[12px] text-subtle truncate">{footer}</div>
        <button type="submit" disabled={busy}
          className={cx("glow-btn inline-flex items-center gap-3 rounded-full bg-gradient-to-b from-[#2F7BFF] to-[#1450E6] pl-6 pr-1.5 h-12 font-display font-semibold text-[15px] transition-[filter,opacity]",
            ready ? "hover:brightness-110" : "opacity-70")}>
          {busy ? "Starting…" : "Start Building"}
          <span className="size-9 rounded-full bg-white grid place-items-center text-blue">{busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-[18px]" strokeWidth={2.5} />}</span>
        </button>
      </div>
    </form>
  );
}
