import { useRef, useState } from "react";
import { Link } from "react-router";
import { Database, ShieldCheck } from "lucide-react";
import { Button } from "../../components/ui";
import { api } from "../../lib/api";

type Readiness = {
  stage: "configuration" | "schema";
  detail?: string;
  schemaVerified: boolean;
  browserVerified: false;
  checks: { guestRequest: boolean; staffDesk: boolean; tablePrivacy: boolean };
};

export function RuntimeGuide({ projectId, isZuri, canAdmin, revision, backendStatus, sw, onVerified }: {
  projectId: string; isZuri: boolean; canAdmin: boolean; revision: string;
  backendStatus?: string; sw: boolean; onVerified: () => void;
}) {
  const [state, setState] = useState<{ revision: string; result?: Readiness; error?: string }>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const result = state?.revision === revision ? state?.result : undefined;
  const error = state?.revision === revision ? state?.error : undefined;
  const t = (eng: string, swa: string) => sw ? swa : eng;
  const check = async () => {
    if (lock.current || !isZuri || !canAdmin || backendStatus !== "active") return;
    lock.current = true; setBusy(true); setState(undefined);
    try {
      const next = await api.get<Readiness>(`/projects/${projectId}/zuri-development-readiness`);
      setState({ revision, result: next });
      if (next.schemaVerified) onVerified();
    } catch (e) { setState({ revision, error: (e as Error).message }); }
    finally { lock.current = false; setBusy(false); }
  };

  return <section aria-label={t("Development backend", "Backend ya majaribio")} className="px-3 py-2 shrink-0 border-b border-line text-xs space-y-1.5">
    <p className="font-semibold flex items-center gap-2"><Database size={14} aria-hidden="true" />{t("Development backend", "Backend ya majaribio")}</p>
    <p className="text-muted">{result?.schemaVerified
      ? t("Booking and staff database structures verified. Guest submission and staff sign-in still need a browser test.", "Muundo wa database ya booking na mapokezi umethibitishwa. Ombi la mgeni na kuingia kwa staff bado vinahitaji jaribio kwenye browser.")
      : backendStatus === "active"
        ? t("Database connected. A connection alone does not verify the app workflow.", "Database imeunganishwa. Muunganisho pekee hauthibitishi mfumo unafanya kazi.")
        : t("Files can be previewed. To test saved data, connect a dedicated development database.", "Unaweza kuona preview. Ili kupima uhifadhi wa data, unganisha database maalumu ya majaribio.")}</p>
    <div className="flex items-center flex-wrap gap-2">
      {canAdmin && <Link className="text-cyan underline underline-offset-2" to={`/app/databases?project=${encodeURIComponent(projectId)}&setup=development`}>{backendStatus
        ? t("Open project database", "Fungua database ya project")
        : t("Connect existing development database", "Unganisha database iliyopo ya majaribio")}</Link>}
      {isZuri && canAdmin && backendStatus === "active" &&
        <Button size="sm" variant="outline" loading={busy} onClick={check}><ShieldCheck size={13} aria-hidden="true" />{t("Verify booking database", "Hakiki database ya booking")}</Button>}
    </div>
    {(result?.detail || error) && <p role="alert" className="text-warn break-words">{result?.detail ?? error}</p>}
    {result?.stage === "schema" && !result.schemaVerified && <ul aria-live="polite" className="text-warn space-y-1">
      {!result.checks.guestRequest && <li>{t("Guest booking access is not ready.", "Ruhusa ya mgeni kutuma booking haiko tayari.")}</li>}
      {!result.checks.staffDesk && <li>{t("Staff database operations are not ready.", "Shughuli za database za mapokezi haziko tayari.")}</li>}
      {!result.checks.tablePrivacy && <li>{t("Booking-table privacy checks did not pass.", "Ukaguzi wa faragha ya taarifa za booking haujapita.")}</li>}
    </ul>}
  </section>;
}
