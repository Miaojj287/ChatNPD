// Keep model-supplied question IDs as literal own properties in the wire record.
export function questionAnswerResponse(questions, drafts) {
  const entries = [];
  let optionSelectionCount = 0;
  let freeformResponseCount = 0;

  for (let index = 0; index < questions.length; index += 1) {
    const question = questions[index];
    const draft = drafts[index];
    const selectedOptionId = draft?.selectedOptionId ?? null;
    let answer = "";

    if (question.options.length > 0) {
      if (selectedOptionId != null) {
        answer = question.options.find(option => option.label === selectedOptionId)?.label?.trim() ?? "";
        if (answer.length > 0) optionSelectionCount += 1;
      }
    } else {
      answer = draft?.freeformText?.trim() ?? "";
      if (answer.length > 0) freeformResponseCount += 1;
    }

    if (answer.length === 0 && question.isOther) {
      answer = draft?.freeformText?.trim() ?? "";
      if (answer.length > 0) freeformResponseCount += 1;
    }
    if (answer.length > 0) entries.push([question.id, { answers: [answer] }]);
  }

  return {
    response: { answers: Object.fromEntries(entries) },
    optionSelectionCount,
    freeformResponseCount,
  };
}

// The conversation display uses value arrays while the server uses {answers}.
export function userInputAnswerValues(answers) {
  return Object.fromEntries(
    Object.entries(answers).filter(([, value]) => value).map(([id, value]) => [id, [...value.answers]]),
  );
}
