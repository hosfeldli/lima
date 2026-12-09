// swift-tools-version: 6.0

import PackageDescription

// Lima native runtime. Every target communicates through LimaProtocol
// types rather than another target's internal state (spec §13).
let package = Package(
    name: "LimaNative",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "lima-host", targets: ["LimaHost"]),
        .library(name: "LimaRuntime", targets: ["LimaRuntime"])
    ],
    targets: [
        .target(name: "LimaProtocol"),
        .target(name: "LimaAuthorization", dependencies: ["LimaProtocol"]),
        .target(name: "LimaStorage"),
        .target(name: "LimaNotes", dependencies: ["LimaStorage"]),
        // On-device learning (opt-in): small non-generative models trained
        // from explicit actions, and sentence embeddings for hybrid search.
        .target(name: "LimaLearning"),
        .target(name: "LimaSearch", dependencies: ["LimaLearning"]),
        .target(name: "LimaContext", dependencies: ["LimaStorage"]),
        // Apple Shortcuts actions (App Intents). Imports nothing of Lima's so the
        // repack can extract its metadata on its own (browser/scripts/repack.sh).
        .target(name: "LimaShortcuts"),
        // What the Share extension (native/Extensions/LimaShare) leaves for the
        // runtime. Imports nothing of Lima's so the repack can build the
        // extension from it with swiftc (browser/scripts/share_extension.sh).
        .target(name: "LimaShareDrop"),
        .target(
            name: "LimaRuntime",
            dependencies: ["LimaProtocol", "LimaAuthorization", "LimaStorage",
                           "LimaNotes", "LimaSearch", "LimaContext", "LimaShareDrop", "LimaLearning"],
            resources: [.copy("Resources/emoji-test.txt")]
        ),
        .executableTarget(
            name: "LimaHost",
            dependencies: ["LimaRuntime", "LimaProtocol", "LimaAuthorization", "LimaShortcuts", "LimaStorage"],
            exclude: ["Support"],
            linkerSettings: [.unsafeFlags(["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist",
                                           "-Xlinker", Context.packageDirectory + "/Sources/LimaHost/Support/Info.plist"])]
        ),
        .testTarget(name: "LimaProtocolTests", dependencies: ["LimaProtocol"]),
        .testTarget(name: "LimaAuthorizationTests", dependencies: ["LimaAuthorization"]),
        .testTarget(name: "LimaStorageTests", dependencies: ["LimaStorage"]),
        .testTarget(name: "LimaNotesTests", dependencies: ["LimaNotes", "LimaStorage"]),
        .testTarget(name: "LimaSearchTests", dependencies: ["LimaSearch", "LimaShareDrop", "LimaLearning"]),
        .testTarget(name: "LimaLearningTests", dependencies: ["LimaShareDrop", "LimaLearning"]),
        .testTarget(name: "LimaRuntimeTests", dependencies: ["LimaRuntime", "LimaProtocol", "LimaAuthorization", "LimaSearch", "LimaContext", "LimaStorage", "LimaShareDrop", "LimaLearning"])
    ],
    swiftLanguageModes: [.v6]
)
