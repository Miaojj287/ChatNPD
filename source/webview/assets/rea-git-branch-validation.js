/** Git branch-ref validation for the original creation and worktree controls. */
export function gitBranchNameProblem(name) {
  if (typeof name !== "string" || name.length === 0) return "empty";
  if (name === "HEAD" || name.startsWith("-")) return "reserved";
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//")) return "slash";
  if (/[\x00-\x20\x7f]/u.test(name) || /[~^:?*\[\\]/u.test(name)) return "characters";
  if (name.includes("..") || name.includes("@{")) return "sequence";
  if (name.endsWith(".") || name.split("/").some(part => part.startsWith("."))) return "dot";
  if (name.split("/").some(part => part.endsWith(".lock"))) return "lock";
  return null;
}

export function validGitBranchName(name) { return gitBranchNameProblem(name) == null; }

export function gitBranchNameMessage(problem, language = "en") {
  const zh = language.toLowerCase().startsWith("zh");
  if (problem === "empty") return zh ? "请输入分支名称。" : "Enter a branch name.";
  if (problem === "slash") return zh ? "分支名称不能以斜杠开头或结尾，也不能包含连续斜杠。" : "A branch name cannot start or end with a slash or contain consecutive slashes.";
  if (problem === "sequence") return zh ? "分支名称不能包含“..”或“@{”。" : "A branch name cannot contain “..” or “@{”.";
  if (problem === "dot") return zh ? "分支名称不能以点结尾，路径部分不能以点开头。" : "A branch name cannot end with a dot or have a path segment starting with a dot.";
  if (problem === "lock") return zh ? "分支名称的路径部分不能以“.lock”结尾。" : "A branch path segment cannot end with “.lock”.";
  if (problem === "reserved") return zh ? "HEAD 为保留名称，分支名称也不能以“-”开头。" : "HEAD is reserved, and a branch name cannot start with “-”.";
  if (problem === "characters") return zh ? "分支名称不能包含空格、控制字符或 ~ ^ : ? * [ 和反斜杠。" : "A branch name cannot contain spaces, control characters, or ~ ^ : ? * [ and backslashes.";
  return "";
}
