import Darwin
import Foundation

enum ComponentFixtureScope {
    // Check the physical path before opening it. Keep the descriptor for the
    // capture write so replacing a path cannot redirect an already approved capture.
    static func openRoot(_ path: String, parent: String = ComponentScopeRules.parent,
                         name: String = ComponentScopeRules.name) -> Int32? {
        let owner = getuid()
        guard owner != 0, !path.utf8.contains(0),
              let separator = path.lastIndex(of: "/"), path[..<separator] == parent,
              path[path.index(after: separator)...].range(of: name, options: .regularExpression) != nil,
              let resolved = realpath(path, nil) else { return nil }
        defer { free(resolved) }
        guard String(cString: resolved) == path else { return nil }
        var original = stat()
        guard lstat(path, &original) == 0, privateDirectory(original, owner: owner) else { return nil }
        let descriptor = open(path, O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW | O_RDONLY)
        guard descriptor >= 0 else { return nil }
        var opened = stat()
        guard fstat(descriptor, &opened) == 0, privateDirectory(opened, owner: owner),
              opened.st_dev == original.st_dev, opened.st_ino == original.st_ino else {
            close(descriptor)
            return nil
        }
        return descriptor
    }

    private static func privateDirectory(_ entry: stat, owner: uid_t) -> Bool {
        entry.st_uid == owner && entry.st_mode & S_IFMT == S_IFDIR && entry.st_mode & 0o7777 == 0o700
    }
}
