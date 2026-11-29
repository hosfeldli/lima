import Darwin
import Foundation
import LimaStorage

struct ExecutionProcess: Encodable, Sendable {
    struct Identity: Codable, Hashable, Sendable {
        let pid: Int32
        let seconds: UInt64
        let microseconds: UInt64
    }

    let identity: Identity
    var pid: Int32 { identity.pid }
    var parentPID: Int32
    var name: String
    var memoryBytes: UInt64
    var type: String

    private enum CodingKeys: String, CodingKey { case pid, parentPID, name, memoryBytes, type }
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(pid, forKey: .pid)
        try container.encode(parentPID, forKey: .parentPID)
        try container.encode(name, forKey: .name)
        try container.encode(memoryBytes, forKey: .memoryBytes)
        try container.encode(type, forKey: .type)
    }

    static func inspect(_ pid: Int32) -> ExecutionProcess? {
        guard pid > 0 else { return nil }
        var bsd = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &bsd, size) == size, bsd.pbi_start_tvsec > 0,
              bsd.pbi_status != UInt32(SZOMB) else { return nil }
        var task = proc_taskinfo()
        _ = proc_pidinfo(pid, PROC_PIDTASKINFO, 0, &task, Int32(MemoryLayout<proc_taskinfo>.size))
        let name = withUnsafeBytes(of: bsd.pbi_comm) { data in
            String(decoding: data.prefix { $0 != 0 }, as: UTF8.self)
        }
        return ExecutionProcess(identity: .init(pid: pid, seconds: bsd.pbi_start_tvsec, microseconds: bsd.pbi_start_tvusec),
            parentPID: Int32(bsd.pbi_ppid), name: name, memoryBytes: task.pti_resident_size, type: "Supporting process")
    }

    static func children(_ pid: Int32) -> [Int32] {
        var result = [Int32](repeating: 0, count: 256)
        let count = result.withUnsafeMutableBytes { bytes in
            proc_listpids(UInt32(PROC_PPID_ONLY), UInt32(pid), bytes.baseAddress, Int32(bytes.count))
        }
        return Array(result.prefix(max(0, Int(count) / MemoryLayout<Int32>.stride))).filter { $0 > 0 }
    }
}

/// Retains only processes previously observed in a supervised tree. PID
/// birth times prevent a reused PID from inheriting an earlier chat.
actor ExecutionProcessLedger {
    private let store: EncryptedStore
    private var known: [String: [ExecutionProcess.Identity]]?
    private var visible: [String: [ExecutionProcess]] = [:]

    init(store: EncryptedStore) { self.store = store }

    func refresh(_ roots: [String: [Int32]]) async {
        if known == nil {
            let saved = try? await store.get([String: [ExecutionProcess.Identity]].self, collection: "provider-processes", id: "observed")
            if known == nil { known = saved ?? [:] }
        }
        let previous = known ?? [:]
        var updated: [String: [ExecutionProcess.Identity]] = [:]
        var rows: [String: [ExecutionProcess]] = [:]
        for chat in Set(previous.keys).union(roots.keys) {
            let rootIDs = Set(roots[chat] ?? [])
            let live = rootIDs.sorted().compactMap(ExecutionProcess.inspect)
            let retained = (previous[chat] ?? []).compactMap { identity -> ExecutionProcess? in
                guard let process = ExecutionProcess.inspect(identity.pid), process.identity == identity else { return nil }
                return process
            }
            var captured = live
            var visited = Set(live.map(\.pid))
            var linked = visited
            var cursor = 0
            func expand(_ liveTree: Bool) {
                while cursor < captured.count, captured.count < 200 {
                    let parent = captured[cursor].pid
                    cursor += 1
                    for pid in ExecutionProcess.children(parent) where visited.insert(pid).inserted {
                        guard let child = ExecutionProcess.inspect(pid), child.parentPID == parent else { continue }
                        if liveTree { linked.insert(pid) }
                        captured.append(child)
                        if captured.count == 200 { break }
                    }
                }
            }
            expand(true)
            for process in retained where captured.count < 200 && visited.insert(process.pid).inserted { captured.append(process) }
            expand(false)
            guard !captured.isEmpty else { continue }
            rows[chat] = captured.map { process in
                var row = process
                if rootIDs.contains(row.pid) { row.type = "Provider" }
                else if !linked.contains(row.pid) { row.type = "Detached supporting process" }
                return row
            }
            updated[chat] = captured.map(\.identity).sorted { $0.pid < $1.pid }
        }
        known = updated
        visible = rows
        if previous != updated {
            try? await store.put(updated, collection: "provider-processes", id: "observed")
        }
    }

    func processes(chatID: String) -> [ExecutionProcess] { visible[chatID] ?? [] }
    var hasProcesses: Bool { !visible.isEmpty }
}
