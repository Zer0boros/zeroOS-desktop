import Foundation
import CryptoKit
import Darwin

enum RememberedKeyError:Error {case unsafe, corrupt, full, writeUncertain}
struct RememberedKey:Codable,Equatable {
    let publicKey:String,ceiling:String,storeId:String
    let epoch:Int,pairedAt:Double
    var valid:Bool {
        guard ["admin","content"].contains(ceiling),UUID(uuidString:storeId)?.uuidString.lowercased()==storeId,
              epoch>=0,pairedAt.isFinite,pairedAt>0,pairedAt.rounded()==pairedAt,
              publicKey.range(of:"^[A-Za-z0-9_-]{87}$",options:.regularExpression) != nil,
              let bytes=Data(base64Encoded:publicKey.replacingOccurrences(of:"-",with:"+").replacingOccurrences(of:"_",with:"/")+"="),
              (try? P256.Signing.PublicKey(x963Representation:bytes)) != nil else{return false}
        return true
    }
}
/// Only the native controller owns this bounded public-key record. No session authority.
struct RememberedKeys {
    let directory:URL
    init(directory:URL=QualificationGuard.configurationDirectory){self.directory=directory}
    private let name="controller-paired-keys.json"
    private struct Record:Codable {let version:Int;let keys:[RememberedKey]}
    private func encoded(_ keys:[RememberedKey]) throws -> Data {
        let encoder=JSONEncoder();encoder.outputFormatting=[.sortedKeys,.withoutEscapingSlashes]
        return try encoder.encode(Record(version:1,keys:keys))
    }
    private func openDirectory() throws -> Int32 {
        let parts=directory.path.split(separator:"/",omittingEmptySubsequences:true).map(String.init)
        guard directory.isFileURL,directory.path.hasPrefix("/"),!parts.isEmpty,!parts.contains("."),!parts.contains("..") else{throw RememberedKeyError.unsafe}
        var fd=open("/",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC)
        guard fd>=0 else{throw RememberedKeyError.unsafe}
        for (index,part) in parts.enumerated() {
            if index==parts.count-1 && mkdirat(fd,part,0o700) != 0 && errno != EEXIST {close(fd);throw RememberedKeyError.unsafe}
            let child=openat(fd,part,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC)
            close(fd);guard child>=0 else{throw RememberedKeyError.unsafe};fd=child
        }
        var info=stat()
        guard fstat(fd,&info)==0,info.st_uid==geteuid(),info.st_mode & 0o022 == 0 else{close(fd);throw RememberedKeyError.unsafe}
        return fd
    }
    private func read(_ parent:Int32) throws -> [RememberedKey] {
        let fd=openat(parent,name,O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK)
        if fd<0 {if errno==ENOENT{return []};throw RememberedKeyError.unsafe}
        defer{close(fd)}
        var info=stat()
        guard fstat(fd,&info)==0,info.st_mode & S_IFMT == S_IFREG,info.st_uid==geteuid(),info.st_mode & 0o777==0o600,
              info.st_nlink==1,info.st_size>0,info.st_size<=8192 else{throw RememberedKeyError.unsafe}
        var bytes=[UInt8](repeating:0,count:8193);let count=Darwin.read(fd,&bytes,bytes.count)
        guard count==info.st_size else{throw RememberedKeyError.corrupt}
        let data=Data(bytes.prefix(count))
        guard let record=try? JSONDecoder().decode(Record.self,from:data),record.version==1,record.keys.count<=8,
              record.keys.allSatisfy({$0.valid}),["admin","content"].allSatisfy({ceiling in record.keys.filter{$0.ceiling==ceiling}.count<=4}),
              Set(record.keys.map{$0.ceiling+":"+$0.publicKey}).count==record.keys.count,
              try encoded(record.keys)==data else{throw RememberedKeyError.corrupt}
        return record.keys
    }
    func read() throws -> [RememberedKey] {let parent=try openDirectory();defer{close(parent)};return try read(parent)}
    private func write(_ keys:[RememberedKey],parent:Int32,recover:Bool=false) throws {
        // Explicit Forget replaces only this directory entry, never a link target/alias.
        var boundary=stat()
        guard fstat(parent,&boundary)==0,boundary.st_mode & 0o300 == 0o300 else{throw RememberedKeyError.unsafe}
        var info=stat()
        if fstatat(parent,name,&info,AT_SYMLINK_NOFOLLOW)==0 {
            guard info.st_uid==geteuid() else{throw RememberedKeyError.unsafe}
            if recover {guard [S_IFREG,S_IFLNK].contains(info.st_mode & S_IFMT) else{throw RememberedKeyError.unsafe}}
            else {guard info.st_mode & S_IFMT==S_IFREG,info.st_nlink==1,info.st_mode & 0o777==0o600 else{throw RememberedKeyError.unsafe}}
        } else if errno != ENOENT {throw RememberedKeyError.unsafe}
        let temporary=".controller-paired-"+UUID().uuidString
        let fd=openat(parent,temporary,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0o600)
        guard fd>=0 else{throw RememberedKeyError.writeUncertain}
        defer{close(fd);unlinkat(parent,temporary,0)}
        let data=try encoded(keys)
        let written=data.withUnsafeBytes{Darwin.write(fd,$0.baseAddress,data.count)}
        guard written==data.count,fsync(fd)==0,renameat(parent,temporary,parent,name)==0,fsync(parent)==0 else{throw RememberedKeyError.writeUncertain}
    }
    static func oldestCurrentContentKey(for binding:RememberedKey, in occupied:[RememberedKey])->RememberedKey? {
        guard binding.ceiling=="content",occupied.count==4,
              occupied.allSatisfy({$0.ceiling=="content" && $0.storeId==binding.storeId && $0.epoch==binding.epoch}) else{return nil}
        return occupied.min{$0.pairedAt<$1.pairedAt}
    }
    func remember(_ binding:RememberedKey,replacing expectedOldest:RememberedKey?=nil) throws {
        guard binding.valid else{throw RememberedKeyError.corrupt}
        let parent=try openDirectory();defer{close(parent)}
        var keys=try read(parent)
        // Same key after epoch/store change replaces its old binding only after fresh approval.
        keys.removeAll{$0.ceiling==binding.ceiling && $0.publicKey==binding.publicKey}
        let occupied=keys.filter{$0.ceiling==binding.ceiling}
        if occupied.count==4 {
            guard let expectedOldest,Self.oldestCurrentContentKey(for:binding,in:occupied)==expectedOldest else{throw RememberedKeyError.full}
            keys.removeAll{$0==expectedOldest}
        }
        keys.append(binding);try write(keys,parent:parent)
    }
    func forget() throws {
        let parent=try openDirectory();defer{close(parent)}
        do {try write([],parent:parent,recover:true);return} catch {
            // Allocation/write failure may still permit removal of this exact app-owned entry.
            // Revalidate the same no-follow parent and entry; never touch a target or alias.
            var boundary=stat(),info=stat()
            guard fstat(parent,&boundary)==0,boundary.st_uid==geteuid(),boundary.st_mode & 0o022==0,
                  boundary.st_mode & 0o300==0o300 else{throw RememberedKeyError.unsafe}
            if fstatat(parent,name,&info,AT_SYMLINK_NOFOLLOW)==0 {
                guard info.st_uid==geteuid(),[S_IFREG,S_IFLNK].contains(info.st_mode & S_IFMT) else{throw RememberedKeyError.unsafe}
                guard unlinkat(parent,name,0)==0 else{throw RememberedKeyError.writeUncertain}
            } else if errno != ENOENT {throw RememberedKeyError.unsafe}
            guard fsync(parent)==0 else{throw RememberedKeyError.writeUncertain}
        }
    }
}
