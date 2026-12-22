/* P3 fixed-fd kernel peer query. No payload reads, commands, paths or identity arguments. */
#include <sys/types.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <mach/message.h>
#include <stdio.h>
#include <unistd.h>
int main(int argc, char **argv) {
    (void)argv;
    const int fd = 3;
    struct stat st;
    struct sockaddr_storage address;
    socklen_t address_len = sizeof(address), type_len = sizeof(int);
    int type = 0;
    audit_token_t token = {0};
    socklen_t token_len = sizeof(token), pid_len = sizeof(pid_t);
    pid_t pid = 0;
    uid_t uid = 0;
    gid_t gid = 0;
    if (argc != 1 || fstat(fd, &st) || !S_ISSOCK(st.st_mode) ||
        getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &type_len) || type != SOCK_STREAM ||
        getpeername(fd, (struct sockaddr *)&address, &address_len) || address.ss_family != AF_UNIX ||
        getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &token_len) || token_len != sizeof(token) ||
        getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &pid_len) || pid_len != sizeof(pid) ||
        getpeereid(fd, &uid, &gid) || token.val[1] != token.val[3] || uid != token.val[1] ||
        pid <= 0 || (unsigned)pid != token.val[5] || token.val[7] == 0) {
        fputs("Peer unavailable.\n", stderr);
        return 65;
    }
    printf("{\"uid\":%u,\"pid\":%u,\"pidversion\":%u}\n", token.val[1], token.val[5], token.val[7]);
    return 0;
}
