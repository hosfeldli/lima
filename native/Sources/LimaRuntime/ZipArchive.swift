import Compression
import Foundation

/// A small, strict ZIP reader for the isolated helper (`IsolatedWorker`):
/// it lists an archive and reads named entries from bytes it was handed,
/// never from a path. Stored and DEFLATE entries only; encrypted entries,
/// overlapping or out-of-range data, and entries that inflate beyond their
/// stated size or the caller's limits are refused. ZIP64 sizes and offsets
/// are read. Used for ZIP, EPUB, XLSX and iWork previews.
struct ZipArchive {
    struct Entry: Codable, Equatable, Sendable {
        var name: String
        var size: Int
        var packed: Int
        var method: Int
        var crc: UInt32
        var offset: Int
        var encrypted: Bool
    }

    enum Failure: Error, CustomStringConvertible {
        case notZip, damaged(String), tooLarge(String), unsupported(String), missing(String)
        var description: String {
            switch self {
            case .notZip: "This isn't a ZIP archive."
            case .damaged(let why): "This archive is damaged (\(why))."
            case .tooLarge(let what): "\(what) is too large to open."
            case .unsupported(let what): "Lima can't open \(what)."
            case .missing(let name): "\(name) isn't in this archive."
            }
        }
    }

    static let maxEntries = 50_000

    let data: Data
    private(set) var entries: [Entry] = []
    private var byName: [String: Int] = [:]

    init(_ data: Data) throws {
        self.data = data
        try readDirectory()
    }

    // MARK: Little-endian reads, bounds-checked

    private func u16(_ at: Int) throws -> Int {
        guard at >= 0, at + 2 <= data.count else { throw Failure.damaged("short read") }
        let base = data.startIndex + at
        return Int(data[base]) | Int(data[base + 1]) << 8
    }

    private func u32(_ at: Int) throws -> Int {
        guard at >= 0, at + 4 <= data.count else { throw Failure.damaged("short read") }
        let base = data.startIndex + at
        return Int(data[base]) | Int(data[base + 1]) << 8 | Int(data[base + 2]) << 16 | Int(data[base + 3]) << 24
    }

    private func u64(_ at: Int) throws -> Int {
        let low = try u32(at), high = try u32(at + 4)
        guard high < 1 << 20 else { throw Failure.damaged("size out of range") }
        return low | high << 32
    }

    private func bytes(_ at: Int, _ count: Int) throws -> Data {
        guard at >= 0, count >= 0, at + count <= data.count else { throw Failure.damaged("short read") }
        return data.subdata(in: data.startIndex + at ..< data.startIndex + at + count)
    }

    // MARK: Central directory

    private mutating func readDirectory() throws {
        guard data.count >= 22 else { throw Failure.notZip }
        // The end-of-central-directory record sits within the last 64 KB + 22 bytes.
        var end = -1
        var cursor = data.count - 22
        let floor = max(0, data.count - 22 - 65_535)
        while cursor >= floor {
            if try u32(cursor) == 0x0605_4b50 { end = cursor; break }
            cursor -= 1
        }
        guard end >= 0 else { throw Failure.notZip }
        var count = try u16(end + 10)
        var directorySize = try u32(end + 12)
        var directoryOffset = try u32(end + 16)
        if count == 0xFFFF || directorySize == 0xFFFF_FFFF || directoryOffset == 0xFFFF_FFFF, end >= 20, try u32(end - 20) == 0x0706_4b50 {
            let record = try u64(end - 20 + 8)
            guard try u32(record) == 0x0606_4b50 else { throw Failure.damaged("ZIP64 record") }
            count = try u64(record + 32)
            directorySize = try u64(record + 40)
            directoryOffset = try u64(record + 48)
        }
        guard count <= Self.maxEntries else { throw Failure.tooLarge("An archive with \(count) files") }
        guard directoryOffset + directorySize <= data.count else { throw Failure.damaged("directory out of range") }
        var at = directoryOffset
        entries.reserveCapacity(count)
        for _ in 0..<count {
            guard try u32(at) == 0x0201_4b50 else { throw Failure.damaged("directory entry") }
            let flags = try u16(at + 8)
            let method = try u16(at + 10)
            let crc = UInt32(try u32(at + 16))
            var packed = try u32(at + 20)
            var size = try u32(at + 24)
            let nameLength = try u16(at + 28), extraLength = try u16(at + 30), commentLength = try u16(at + 32)
            var offset = try u32(at + 42)
            let nameData = try bytes(at + 46, nameLength)
            // ZIP64 extra field: the 0xFFFFFFFF sizes and offset, in order.
            var extra = at + 46 + nameLength
            let extraEnd = extra + extraLength
            while extra + 4 <= extraEnd {
                let tag = try u16(extra), length = try u16(extra + 2)
                if tag == 0x0001 {
                    var field = extra + 4
                    if size == 0xFFFF_FFFF { size = try u64(field); field += 8 }
                    if packed == 0xFFFF_FFFF { packed = try u64(field); field += 8 }
                    if offset == 0xFFFF_FFFF { offset = try u64(field); field += 8 }
                }
                extra += 4 + length
            }
            let name = String(decoding: nameData, as: UTF8.self)
            guard !name.contains("\0") else { throw Failure.damaged("file name") }
            let entry = Entry(name: name, size: size, packed: packed, method: method, crc: crc, offset: offset, encrypted: flags & 1 != 0)
            if byName[name] == nil { byName[name] = entries.count }
            entries.append(entry)
            at = extraEnd + commentLength
        }
    }

    func entry(_ name: String) -> Entry? { byName[name].map { entries[$0] } }

    /// The entry's bytes, refused when it is (or claims to be) larger than `limit`.
    func read(_ name: String, limit: Int) throws -> Data {
        guard let entry = entry(name) else { throw Failure.missing(name) }
        return try read(entry, limit: limit)
    }

    func read(_ entry: Entry, limit: Int) throws -> Data {
        guard !entry.encrypted else { throw Failure.unsupported("an encrypted file") }
        guard entry.size <= limit else { throw Failure.tooLarge(entry.name) }
        guard try u32(entry.offset) == 0x0403_4b50 else { throw Failure.damaged("local header") }
        let start = entry.offset + 30 + (try u16(entry.offset + 26)) + (try u16(entry.offset + 28))
        guard entry.packed >= 0, start + entry.packed <= data.count else { throw Failure.damaged("data out of range") }
        let output: Data
        switch entry.method {
        case 0:
            guard entry.packed == entry.size else { throw Failure.damaged("stored size") }
            output = try bytes(start, entry.packed)
        case 8:
            output = try Self.inflate(data, from: start, count: entry.packed, expected: entry.size)
        default:
            throw Failure.unsupported("this kind of compression (\(entry.method))")
        }
        guard Self.crc32(output) == entry.crc else { throw Failure.damaged("checksum") }
        return output
    }

    /// Raw DEFLATE into a buffer of exactly the stated size: an entry that
    /// inflates further (a ZIP bomb lying about its size) fails its checksum.
    static func inflate(_ data: Data, from start: Int, count: Int, expected: Int) throws -> Data {
        if expected == 0 { return Data() }
        var output = Data(count: expected)
        let written = data.withUnsafeBytes { (source: UnsafeRawBufferPointer) -> Int in
            output.withUnsafeMutableBytes { (target: UnsafeMutableRawBufferPointer) -> Int in
                guard let base = source.baseAddress, let out = target.baseAddress else { return 0 }
                return compression_decode_buffer(out.assumingMemoryBound(to: UInt8.self), expected,
                                                 base.advanced(by: start).assumingMemoryBound(to: UInt8.self), count, nil, COMPRESSION_ZLIB)
            }
        }
        guard written == expected else { throw Failure.damaged("compressed data") }
        return output
    }

    private static let table: [UInt32] = (0..<256).map { index -> UInt32 in
        var value = UInt32(index)
        for _ in 0..<8 { value = value & 1 != 0 ? 0xEDB8_8320 ^ (value >> 1) : value >> 1 }
        return value
    }

    static func crc32(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xFFFF_FFFF
        data.withUnsafeBytes { buffer in
            for byte in buffer { crc = table[Int((crc ^ UInt32(byte)) & 0xFF)] ^ (crc >> 8) }
        }
        return crc ^ 0xFFFF_FFFF
    }
}
