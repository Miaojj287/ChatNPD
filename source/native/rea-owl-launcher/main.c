// Finder entry for the original host, which selects userData before JavaScript.
// The original runtime remains Contents/MacOS/ChatGPT; this entry only supplies
// the existing ChatNPD profile path, then replaces itself without a shell.
#include <mach-o/dyld.h>
#include <errno.h>
#include <limits.h>
#include <pwd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int chatnpd_retire_browser_profiles(const char *data, const char *runtime);

static int fail(const char *message) {
  fprintf(stderr, "ChatNPD: %s\n", message);
  return 1;
}

int main(int argc, char **argv) {
  uint32_t size = 0;
  _NSGetExecutablePath(NULL, &size);
  if (size == 0 || size > 32768) return fail("Cannot resolve application entry");
  char *entry = malloc(size);
  if (!entry || _NSGetExecutablePath(entry, &size) != 0) return fail("Cannot resolve application entry");
  char resolved[PATH_MAX];
  if (!realpath(entry, resolved)) return fail("Cannot resolve application location");
  free(entry);
  char *last = strrchr(resolved, '/');
  if (!last || strcmp(last, "/ChatNPD") != 0) return fail("Invalid application entry name");
  *last = '\0';
  const char *suffix = "/Contents/MacOS";
  size_t length = strlen(resolved), suffixLength = strlen(suffix);
  if (length < suffixLength || strcmp(resolved + length - suffixLength, suffix) != 0)
    return fail("Entry is outside an application bundle");
  char runtime[PATH_MAX];
  if (snprintf(runtime, sizeof(runtime), "%s/ChatGPT", resolved) >= (int)sizeof(runtime))
    return fail("Runtime location is too long");
  if (access(runtime, X_OK) != 0) return fail("Application runtime is missing");

  const char *profile = getenv("REA_LOCAL_MODEL_PROFILE");
  if (!profile || !*profile) profile = "user";
  char data[PATH_MAX];
  if (strcmp(profile, "user") == 0) {
    const char *home = getenv("HOME");
    struct passwd *account = getpwuid(getuid());
    if (!home || home[0] != '/') home = account ? account->pw_dir : NULL;
    if (!home || home[0] != '/') return fail("User home is unavailable");
    if (snprintf(data, sizeof(data), "%s/Library/Application Support/Codex Local/electron", home) >= (int)sizeof(data))
      return fail("User profile location is too long");
  } else if (strcmp(profile, "test") == 0) {
    char temporary[PATH_MAX];
    if (!realpath("/tmp", temporary)) return fail("Temporary profile location is unavailable");
    if (snprintf(data, sizeof(data), "%s/rea-codex-current-local-%u/electron", temporary, getuid()) >= (int)sizeof(data))
      return fail("Test profile location is too long");
  } else return fail("REA_LOCAL_MODEL_PROFILE must be user or test");

  if (chatnpd_retire_browser_profiles(data, runtime) != 0) return 1;

  char option[PATH_MAX + 32];
  snprintf(option, sizeof(option), "--user-data-dir=%s", data);
  int has_browser_signin_option = 0;
  for (int index = 1; index < argc; index++) {
    if (strcmp(argv[index], "--allow-browser-signin") == 0 ||
        strncmp(argv[index], "--allow-browser-signin=", 23) == 0)
      has_browser_signin_option = 1;
  }
  char **arguments = calloc((size_t)argc + 3, sizeof(char *));
  if (!arguments) return fail("Cannot prepare startup arguments");
  size_t next = 0;
  arguments[next++] = runtime;
  for (int index = 1; index < argc; index++) {
    // The application owns its existing profile. Do not allow a second copy
    // of Chromium's switch to select another app's account profile.
    if (strcmp(argv[index], "--user-data-dir") == 0) {
      if (index + 1 < argc) index++;
      continue;
    }
    if (strncmp(argv[index], "--user-data-dir=", 16) == 0) continue;
    arguments[next++] = argv[index];
  }
  if (!has_browser_signin_option) arguments[next++] = "--allow-browser-signin=true";
  arguments[next++] = option;
  arguments[next] = NULL;
  execv(runtime, arguments);
  int error = errno;
  perror("ChatNPD runtime startup");
  free(arguments);
  return error == ENOENT ? 127 : 1;
}
