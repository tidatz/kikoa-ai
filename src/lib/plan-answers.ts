type Question = { question: string; defaultAssumption?: string; answer?: string };

export function changedPlanAnswers(questions: readonly Question[], answers: readonly string[]) {
  return questions.flatMap((q,i)=>{
    const answer = answers[i]?.trim();
    const baseline = (q.answer || q.defaultAssumption || "").trim();
    return answer && answer !== baseline ? [{question:q.question,answer}] : [];
  });
}
