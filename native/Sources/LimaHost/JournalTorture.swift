import Foundation
import LimaStorage

/// `lima-host journal-torture`: a stand-in for a store under constant
/// writes, for the test that kills it with SIGKILL part-way through and
/// checks that recovery leaves whole generations only.
///
/// Replace: each generation fills the file with one byte value (its number
/// mod 251), at a length that changes each time. Append: each generation adds
/// one 48 KB record of one byte value. Prints "ready" once the first write
/// is done, then writes until killed.
enum JournalTorture {
    static let recordSize = 48 * 1024

    static func payload(_ generation: Int) -> Data {
        Data(repeating: UInt8(generation % 251), count: 200_000 + (generation % 7) * 37_000)
    }

    static func run(file: URL, append: Bool) -> Never {
        var generation = 1
        while true {
            do {
                if append {
                    try JournaledFile.append(Data(repeating: UInt8(generation % 251), count: recordSize), to: file)
                } else {
                    try JournaledFile.write(payload(generation), to: file)
                }
            } catch {
                FileHandle.standardError.write(Data("journal-torture: \(error)\n".utf8))
                exit(1)
            }
            if generation == 1 { print("ready"); fflush(stdout) }
            generation += 1
        }
    }
}
