#import "InstallerOwnedPythonTeam.h"
#include <limits.h>
#include <stdlib.h>

// Packaging tool. The caller retains the verified descriptor while collecting the signed hash.
int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3) return 2;
        char *end = NULL;
        long fd = strtol(argv[1], &end, 10);
        if (!argv[1][0] || *end || fd < 3 || fd > INT_MAX) return 2;
        return ownedPythonTeam((int)fd, @(argv[2])) ? 0 : 1;
    }
}
