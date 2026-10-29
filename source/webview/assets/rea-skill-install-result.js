export function rejectFailedSkillInstallation(result) {
  if (result != null && typeof result === "object" && !Array.isArray(result) &&
      Object.getOwnPropertyDescriptor(result, "success")?.value === false) {
    const error = new Error("Skill installation failed");
    error.code = "REA_SKILL_INSTALL_FAILED";
    throw error;
  }
  return result;
}

export function reportCurrentSkillInstallationFailure(currentGeneration, originGeneration, report) {
  if (currentGeneration !== originGeneration) return false;
  report();
  return true;
}

export function skillInstallationFailureMessage(locale) {
  return {
    id: "skills.recommended.installFailed",
    defaultMessage: typeof locale === "string" && /^zh(?:-|$)/i.test(locale)
      ? "技能安装失败。请重试。" : "Skill installation failed. Try again.",
    description: "Failure shown when recommended skill installation fails; no source path or installer error details are displayed.",
  };
}
