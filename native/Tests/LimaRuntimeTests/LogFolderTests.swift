import Foundation
import Testing
@testable import LimaRuntime

@Test func testsNeverWriteIntoTheMacsRealLimaLogs() {
    let real = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Lima").standardizedFileURL.path
    #expect(Support.underTest)
    if ProcessInfo.processInfo.environment["LIMA_LOG_DIR"] == nil {
        #expect(!Support.logs.standardizedFileURL.path.hasPrefix(real))
    }
}
