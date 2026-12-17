import { useRef, useState } from "react";
import { Button, Input, Label, Modal, Notice, Select, Textarea } from "../../components/ui";
import { api } from "../../lib/api";

const pattern = /^assets\/kikoa-image-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.svg$/;
type Status = { kind: string; status: string; error?: string; output?: { path?: string } };
export function ProjectImages({ projectId, files, pilot, busy, jobs, onChange }: {
  projectId: string; files: { path: string }[]; pilot: boolean; busy: boolean;
  jobs: Status[]; onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [shape, setShape] = useState("landscape");
  const [confirmed, setConfirmed] = useState(false);
  const [request, setRequest] = useState<"idle" | "sending" | "accepted">("idle");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [downloading, setDownloading] = useState("");
  const locked = useRef(false);
  const generated = files.filter(f => pattern.test(f.path));
  const last = jobs.find(j => j.kind === "project_image");
  if (!pilot && generated.length === 0) return null;
  const pending = request === "sending" || Boolean(last && ["queued", "running"].includes(last.status));
  const endpoint = `/projects/${projectId}/images`;
  return <>
    <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Picha za AI</Button>
    <Modal open={open} onClose={() => setOpen(false)} title="Picha za AI">
      {pilot && !last && request !== "accepted" && <form className="space-y-3" onSubmit={async e => {
        e.preventDefault();
        if (!confirmed || busy || locked.current || prompt.trim().length < 8) return;
        locked.current = true;
        setError(""); setRequest("sending");
        try {
          await api.post(endpoint, { prompt: prompt.trim(), shape, confirm: true });
          setRequest("accepted"); onChange();
        } catch (e) {
          setError((e as Error).message); setRequest("idle");
        } finally { locked.current = false; }
      }}>
        <label className="block"><Label>Eleza picha unayotaka</Label>
          <Textarea required minLength={8} maxLength={1000} value={prompt} onChange={e => setPrompt(e.target.value)}
            placeholder="Mfano: Picha pana ya duka la kahawa lenye mwanga wa asubuhi" /></label>
        <label className="block"><Label>Umbo</Label><Select value={shape} onChange={e => setShape(e.target.value)}>
          <option value="landscape">Pana</option><option value="square">Mraba</option><option value="portrait">Wima</option>
        </Select></label>
        <Notice>Jaribio hili ni la picha moja. KIKOA haitakata AI Coins. Maelezo ya picha yatatumwa kwa mtoa huduma; usiweke taarifa binafsi.</Notice>
        <label className="flex items-center gap-2"><Input type="checkbox" className="!w-auto" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} required />Nakubali kutengeneza picha moja.</label>
        <Button type="submit" loading={request === "sending"} disabled={busy || !confirmed || prompt.trim().length < 8}>Tengeneza picha</Button>
      </form>}
      {(pending || (request === "accepted" && !last)) && <p role="status">Ombi limepokelewa. Picha itaonekana hapa ikikamilika.</p>}
      {(error || last?.status === "failed") && <Notice tone="bad">{error || "Picha haikutengenezwa. Jaribio halitarudiwa kiotomatiki."}</Notice>}
      {generated.map(({ path }) => {
        const url = "/api" + endpoint + "/content?path=" + encodeURIComponent(path);
        return <figure key={path} className="mt-3 space-y-2">
          <img src={url} alt="Picha iliyotengenezwa kwa project hii" className="max-h-72 rounded-lg object-contain" />
          <figcaption className="text-sm break-all"><code>{path}</code></figcaption>
          <p className="text-sm">Nakili njia hii kwenye ukurasa wako. Picha haitachapishwa yenyewe.</p>
          <div className="flex flex-wrap gap-3 items-center">
            <Button size="sm" variant="outline" onClick={async () => {
              try { await navigator.clipboard.writeText(path); setCopied("Njia imenakiliwa."); }
              catch { setCopied("Nakili njia ya picha kutoka juu."); }
            }}>Nakili njia</Button>
            <Button size="sm" variant="outline" loading={downloading === path} disabled={Boolean(downloading)} onClick={async () => {
              setDownloading(path); setCopied("");
              try {
                const response = await fetch(url + "&download=1", { credentials: "same-origin" });
                if (!response.ok || response.headers.get("content-type") !== "image/webp") throw Error("download");
                const blob = URL.createObjectURL(await response.blob()), link = document.createElement("a");
                link.href = blob; link.download = path.split("/").at(-1)!.replace(".svg", ".webp");
                document.body.append(link); link.click(); link.remove();
                setTimeout(() => URL.revokeObjectURL(blob), 30_000);
              } catch { setCopied("Picha haikupakuliwa. Jaribu tena."); }
              finally { setDownloading(""); }
            }}>Pakua WebP</Button>
          </div>
        </figure>;
      })}
      {copied && <p role="status">{copied}</p>}
    </Modal>
  </>;
}
