import { useId, useState } from "react";
import { decisionChoices, type PlanDecision } from "../../lib/plan-answers";

export function PlanDecisions({ questions, answers, onAnswer, disabled, sw }: {
  questions: readonly PlanDecision[]; answers: readonly string[];
  onAnswer: (index: number, answer: string) => void; disabled: boolean; sw: boolean;
}) {
  if (!questions.length) return null;
  return (
    <section className="mt-4 space-y-3" aria-label={sw ? "Maamuzi ya mpango" : "Plan decisions"}>
      <div>
        <h3 className="font-semibold text-sm">{sw ? "Chagua kabla ya kujenga" : "Decide before building"}</h3>
        <p className="text-muted text-xs" role="status">
          {answers.filter(a => a.trim()).length}/{questions.length} {sw ? "yamejibiwa. Hakuna chaguo litakalotumika kimya kimya." : "answered. No option is selected by default."}
        </p>
      </div>
      {questions.map((decision, i) => (
        <Decision key={i} decision={decision} index={i} answer={answers[i] ?? ""} disabled={disabled} sw={sw} onAnswer={a => onAnswer(i, a)} />
      ))}
    </section>
  );
}

function Decision({ decision, index, answer, onAnswer, disabled, sw }: {
  decision: PlanDecision; index: number; answer: string; onAnswer: (answer: string) => void; disabled: boolean; sw: boolean;
}) {
  const id = useId();
  const choices = decisionChoices(decision);
  const [custom, setCustom] = useState(Boolean(answer) && !choices.includes(answer));
  return (
    <fieldset disabled={disabled} className="space-y-2 rounded-lg border border-line p-3" aria-describedby={decision.why ? id + "-why" : undefined}>
      <legend className="px-1 text-sm font-medium">{index + 1}. {decision.question}</legend>
      {decision.why && <p className="text-muted text-xs" id={id + "-why"}>{decision.why}</p>}
      {choices.map(choice => (
        <label key={choice} className="flex items-start gap-2 text-sm break-words">
          <input type="radio" name={id} className="mt-1" checked={!custom && answer === choice}
            onChange={() => { setCustom(false); onAnswer(choice); }} />
          <span className="min-w-0">{choice}
            {choice === decision.defaultAssumption?.trim() && <span className="text-muted"> · {sw ? "Kwenye mpango huu" : "In this plan"}</span>}
          </span>
        </label>
      ))}
      <label className="flex items-start gap-2 text-sm">
        <input type="radio" name={id} className="mt-1" checked={custom}
          onChange={() => { setCustom(true); onAnswer(""); }} />
        {sw ? "Jibu jingine" : "Another answer"}
      </label>
      {custom && (
        <input className="w-full bg-navy-950 border border-line rounded-lg px-3 py-2 text-sm"
          aria-label={decision.question} placeholder={sw ? "Andika jibu lako" : "Enter your answer"}
          maxLength={600} value={answer} onChange={e => onAnswer(e.target.value)} />
      )}
    </fieldset>
  );
}
