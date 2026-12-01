// Lima Browser launcher: Contents/MacOS/lima (CFBundleExecutable).
//
// Gecko compiles its application identity into the binary, so a repacked
// Zen build would otherwise share Zen's profile. This launcher re-execs the
// real binary with `-app Resources/browser/application.ini`, giving Lima its
// own name, profile and remoting identity. Restarts go back through here
// because NSBundle reports this file as the main executable.
//
// The environment always passes through, so MOZ_LOG works either way. Logging
// is set up as a process starts, though, and a second launch only hands its
// request to the Lima that's open. `--debug-launch` stops when that would
// happen, and says where the log will be.
#include <libgen.h>
#include <libproc.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>

// Whether this copy's engine is already open for this user.
static int engineIsOpen(const char *engine) {
    char real[PATH_MAX], path[PROC_PIDPATHINFO_MAXSIZE];
    if (realpath(engine, real) == NULL) return 0;
    int bytes = proc_listpids(PROC_UID_ONLY, getuid(), NULL, 0);
    if (bytes <= 0) return 0;
    // Room for processes that start in between.
    size_t size = (size_t)bytes + 256 * sizeof(pid_t);
    pid_t *pids = calloc(1, size);
    if (!pids) return 0;
    bytes = proc_listpids(PROC_UID_ONLY, getuid(), pids, (int)size);
    int found = 0;
    for (int i = 0; !found && i < bytes / (int)sizeof(pid_t); i++) {
        if (pids[i] <= 0 || pids[i] == getpid()) continue;
        if (proc_pidpath(pids[i], path, sizeof(path)) > 0 && strcmp(path, real) == 0) found = 1;
    }
    free(pids);
    return found;
}

// A separate profile starts a separate Lima, even while another is open.
static int namesProfile(const char *arg) {
    while (*arg == '-') arg++;
    return strcasecmp(arg, "profile") == 0 || strcmp(arg, "P") == 0;
}

int main(int argc, char *argv[]) {
    char self[PATH_MAX], resolved[PATH_MAX];
    uint32_t size = sizeof(self);
    if (_NSGetExecutablePath(self, &size) != 0 || realpath(self, resolved) == NULL) {
        fprintf(stderr, "lima: cannot resolve executable path\n");
        return 1;
    }
    char macos[PATH_MAX];
    strlcpy(macos, dirname(resolved), sizeof(macos));

    char engine[PATH_MAX], ini[PATH_MAX];
    snprintf(engine, sizeof(engine), "%s/zen", macos);
    snprintf(ini, sizeof(ini), "%s/../Resources/browser/application.ini", macos);

    char **args = calloc((size_t)argc + 3, sizeof(char *));
    if (!args) return 1;
    int n = 0;
    args[n++] = engine;
    // Honor an explicit -app from the caller instead of stacking two.
    int callerSetApp = argc > 1 && strcmp(argv[1], "-app") == 0;
    if (!callerSetApp) {
        args[n++] = "-app";
        args[n++] = ini;
    }
    int debugging = 0, ownProfile = 0;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--debug-launch") == 0) { debugging = 1; continue; }
        if (argv[i][0] == '-' && namesProfile(argv[i]) && i + 1 < argc) ownProfile = 1;
        args[n++] = argv[i];
    }
    args[n] = NULL;
    if (debugging) {
        if (!ownProfile && engineIsOpen(engine)) {
            fprintf(stderr, "lima: Lima is already open, and logging can only start with a new copy.\n"
                            "Quit Lima and run this again, or add -profile <folder> to start a separate copy.\n");
            return 1;
        }
        const char *modules = getenv("MOZ_LOG"), *file = getenv("MOZ_LOG_FILE");
        if (!modules || !*modules) {
            fprintf(stderr, "lima: MOZ_LOG isn't set, so nothing extra will be logged.\n"
                            "For example: MOZ_LOG=\"timestamp,MediaManager:5\" MOZ_LOG_FILE=/tmp/lima.log lima --debug-launch\n");
        } else {
            fprintf(stderr, "lima: logging %s to %s\n", modules, file && *file ? file : "this terminal");
        }
    }

    execv(engine, args);
    perror("lima: exec engine");
    return 1;
}
