import CryptoKit
import Foundation

/// Sponsor segments from SponsorBlock's community list (sponsor.ajay.app).
/// Asked the private way SponsorBlock itself offers: by the first four characters
/// of the video ID's SHA-256, so the server never learns which video you watch.
enum SponsorBlock {
    struct Segment: Codable, Sendable, Equatable {
        let segment: [Double]
        let category: String
        let UUID: String
        var actionType: String?
    }

    private struct Video: Decodable {
        let videoID: String
        let segments: [Segment]
    }

    static let categories = ["sponsor"]

    static func hashPrefix(_ videoID: String) -> String {
        let digest = SHA256.hash(data: Data(videoID.utf8))
        return String(digest.map { String(format: "%02x", $0) }.joined().prefix(4))
    }

    static func request(for videoID: String) -> URLRequest {
        var parts = URLComponents(string: "https://sponsor.ajay.app/api/skipSegments/\(hashPrefix(videoID))")!
        let list = "[" + categories.map { "\"\($0)\"" }.joined(separator: ",") + "]"
        parts.queryItems = [URLQueryItem(name: "categories", value: list),
                            URLQueryItem(name: "actionTypes", value: "[\"skip\"]")]
        var request = URLRequest(url: parts.url!, timeoutInterval: 8)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    /// The segments to skip in `videoID`, from a response for its hash prefix.
    static func segments(for videoID: String, in data: Data) -> [Segment] {
        guard let videos = try? JSONDecoder().decode([Video].self, from: data) else { return [] }
        return (videos.first { $0.videoID == videoID }?.segments ?? [])
            .filter { $0.segment.count == 2 && $0.segment[1] > $0.segment[0] && ($0.actionType ?? "skip") == "skip" }
            .sorted { $0.segment[0] < $1.segment[0] }
    }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = URLCache(memoryCapacity: 2_000_000, diskCapacity: 0)
        return URLSession(configuration: config)
    }()

    static func fetch(_ videoID: String) async -> [Segment] {
        guard let (data, response) = try? await session.data(for: request(for: videoID)),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return [] }
        return segments(for: videoID, in: data)
    }
}
