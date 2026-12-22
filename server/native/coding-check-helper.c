/* Internal job helper. No installed service, root privilege or global limits.
 * Build: clang -Wall -Wextra -Werror -O2 coding-check-helper.c -o <private path>
 * Only the trusted watchdog invokes observation/signaling. */
#include <errno.h>
#include <libproc.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc_info.h>
#include <sys/resource.h>
#include <unistd.h>

static unsigned long long number(const char *s) {
    char *end = NULL; errno = 0;
    unsigned long long n = strtoull(s, &end, 10);
    if (errno || !s[0] || *end || s[0] == '-') exit(64);
    return n;
}
static int info(pid_t pid, struct proc_bsdinfo *p) {
    return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, p, sizeof(*p)) == sizeof(*p);
}
static void print_info(pid_t pid, int *first) {
    struct proc_bsdinfo p;
    if (!info(pid, &p)) return;
    printf("%s{\"pid\":%d,\"ppid\":%u,\"group\":%u,\"status\":%u,\"sec\":%llu,\"usec\":%llu}",
        *first ? "" : ",", pid, p.pbi_ppid, p.pbi_pgid, p.pbi_status,
        (unsigned long long)p.pbi_start_tvsec, (unsigned long long)p.pbi_start_tvusec);
    *first = 0;
}
int main(int argc, char **argv) {
    if (argc < 3) return 64;
    if ((!strcmp(argv[1], "launch") || !strcmp(argv[1], "launch-custody"))) {
        if (argc < 7) return 64;
        rlim_t bytes = (rlim_t)number(argv[2]);
        if (!bytes || bytes > 67108864) return 64;
        struct rlimit file = {bytes, bytes}, core = {0, 0};
        if (setrlimit(RLIMIT_FSIZE, &file) || setrlimit(RLIMIT_CORE, &core)) return 71;
        if (!strcmp(argv[1], "launch-custody") && write(3, "E", 1) != 1) return 71;
        /* No ambient authority-bearing descriptors reach sandbox-exec/target. */
        for (int fd = 3, maximum = getdtablesize(); fd < maximum; fd++) close(fd);
        execv(argv[3], &argv[3]);
        perror("check helper exec"); return 71;
    }
#ifdef ZEROOS_DJOB_TEST_MONITOR_LOSS
    if (!strcmp(argv[1], "observe-custody")) return 71;
#endif
    /* Recovery-only complete observation. Legacy observe/signal semantics stay
     * unchanged. No output is emitted until every listed member query succeeds. */
    if ((!strcmp(argv[1], "observe-complete") || !strcmp(argv[1], "observe-custody"))) {
        pid_t group = (pid_t)number(argv[2]);
        if (group <= 1 || argc > 131) return 64;
        pid_t pids[4096]; struct proc_bsdinfo members[4096], extras[128];
        int count = 0, extra_count = 0; errno = 0;
        int size = proc_listpids(PROC_PGRP_ONLY, (uint32_t)group, pids, sizeof(pids));
        if (size < 0 || errno || size >= (int)sizeof(pids) || size % (int)sizeof(pid_t)) return 71;
        for (int i = 0; i < size / (int)sizeof(pid_t); i++) if (pids[i] > 1) {
            errno = 0; struct proc_bsdinfo p;
            if (!info(pids[i], &p)) { if (errno == ESRCH) continue; return 71; }
            /* A process that left the group is not an executing member. */
            if (p.pbi_pgid == (uint32_t)group) members[count++] = p;
        }
        for (int i = 3; i < argc; i++) {
            pid_t pid = (pid_t)number(argv[i]); if (pid <= 1) return 64;
            errno = 0; struct proc_bsdinfo p;
            if (!info(pid, &p)) { if (errno == ESRCH) continue; return 71; }
            extras[extra_count++] = p;
        }
        if (!strcmp(argv[1], "observe-custody")) {
            struct proc_bsdinfo self;
            if (!info(getpid(), &self)) return 71;
            printf("{\"observer\":{\"pid\":%u,\"sec\":%llu,\"usec\":%llu},", self.pbi_pid,(unsigned long long)self.pbi_start_tvsec,(unsigned long long)self.pbi_start_tvusec);
        } else printf("{");
        printf("\"complete\":true,\"group\":%d,\"members\":[", group);
        for (int set = 0; set < 2; set++) {
            struct proc_bsdinfo *list = set ? extras : members; int n = set ? extra_count : count;
            for (int i = 0; i < n; i++) { struct proc_bsdinfo *p = &list[i];
                printf("%s{\"pid\":%u,\"ppid\":%u,\"group\":%u,\"status\":%u,\"sec\":%llu,\"usec\":%llu}",
                    i ? "," : "", p->pbi_pid, p->pbi_ppid, p->pbi_pgid, p->pbi_status,
                    (unsigned long long)p->pbi_start_tvsec, (unsigned long long)p->pbi_start_tvusec);
            }
            if (!set) printf("],\"identities\":[");
        }
        printf("]}\n"); return 0;
    }
    if (!strcmp(argv[1], "observe")) {
        pid_t group = (pid_t)number(argv[2]);
        if (group <= 1) return 64;
        pid_t pids[4096];
        int size = proc_listpids(PROC_PGRP_ONLY, (uint32_t)group, pids, sizeof(pids));
        if (size < 0 || size >= (int)sizeof(pids)) return 71;
        int first = 1; printf("[");
        for (int i = 0; i < size / (int)sizeof(pid_t); i++) if (pids[i] > 1) print_info(pids[i], &first);
        /* Previously observed identities can be checked after leaving the group. */
        for (int i = 3; i < argc; i++) print_info((pid_t)number(argv[i]), &first);
        printf("]\n"); return 0;
    }
    if (!strcmp(argv[1], "signal") && argc == 6) {
        pid_t pid = (pid_t)number(argv[2]);
        int sig = (int)number(argv[5]);
        if (pid <= 1 || (sig != SIGTERM && sig != SIGKILL)) return 64;
        struct proc_bsdinfo p;
        if (!info(pid, &p)) return 0;
        if (p.pbi_start_tvsec != number(argv[3]) || p.pbi_start_tvusec != number(argv[4])) return 75;
        if (kill(pid, sig) && errno != ESRCH) return 71;
        return 0;
    }
    return 64;
}
