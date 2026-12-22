import Foundation
import Darwin

/// Only a named preview namespace may use this owner; no installed browser state is copied.
enum PreviewBrowserProfile {
    enum Failure:Error {case unavailable}
    static func prepare(in parent:URL)throws->URL {
        guard parent.isFileURL,let canonical=realpath(parent.path,nil) else{throw Failure.unavailable}
        defer{free(canonical)}
        guard String(cString:canonical)==parent.path else{throw Failure.unavailable}
        var root=stat()
        guard lstat(parent.path,&root)==0,root.st_mode & S_IFMT == S_IFDIR,root.st_uid==getuid(),root.st_mode & 0o022==0 else{throw Failure.unavailable}
        let directory=parent.appendingPathComponent("browser-profile",isDirectory:true)
        let marker=directory.appendingPathComponent("zeroos-preview-owner.json")
        let expected=Data("{\"profile\":\"preview20261031rb3\",\"version\":1}\n".utf8)
        var st=stat()
        if lstat(directory.path,&st) != 0 {
            guard errno==ENOENT,mkdir(directory.path,0o700)==0 else{throw Failure.unavailable}
            // Failed/partial creation stays unavailable; no reset/adoption.
            try expected.write(to:marker,options:.withoutOverwriting)
            guard chmod(marker.path,0o600)==0 else{throw Failure.unavailable}
        }
        guard lstat(directory.path,&st)==0,st.st_mode & S_IFMT==S_IFDIR,st.st_uid==getuid(),st.st_mode & 0o077==0,
              lstat(marker.path,&st)==0,st.st_mode & S_IFMT==S_IFREG,st.st_uid==getuid(),st.st_nlink==1,st.st_mode & 0o077==0,
              st.st_size==expected.count,try Data(contentsOf:marker)==expected else{throw Failure.unavailable}
        return directory
    }
}
