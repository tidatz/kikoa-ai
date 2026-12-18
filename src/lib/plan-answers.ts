export type PlanDecision = {
  question: string; why?: string; defaultAssumption?: string; options?: readonly string[]; answer?: string;
};

export function completePlanAnswers(questions: readonly PlanDecision[], answers: readonly string[]) {
  return questions.length === answers.length && questions.every((_, i) => Boolean(answers[i]?.trim()));
}

export function changedPlanAnswers(questions: readonly PlanDecision[], answers: readonly string[]) {
  return questions.flatMap((q,i)=>{
    const answer = answers[i]?.trim();
    const baseline = (q.answer || q.defaultAssumption || "").trim();
    return answer && answer !== baseline ? [{question:q.question,answer}] : [];
  });
}

export function decisionChoices(decision: PlanDecision): string[] {
  const recommended = decision.defaultAssumption?.trim();
  const options = Array.isArray(decision.options) ? decision.options : [];
  return [...new Set([...options, recommended].flatMap(choice => typeof choice === "string" && choice.trim() ? [choice.trim()] : []))];
}
