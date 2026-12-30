// swift-tools-version: 6.0
// freekoko-sidecar
//
// HTTP sidecar that wraps the upstream KokoroEngine actor and exposes
// POST /tts, GET /voices, GET /health on localhost:5002, plus the `encode`
// and `extract` subcommands.

import PackageDescription

let package = Package(
    name: "freekoko-sidecar",
    platforms: [
        .macOS(.v15)
    ],
    products: [
        .executable(
            name: "freekoko-sidecar",
            targets: ["FreekokoSidecar"]
        )
    ],
    dependencies: [
        // Upstream KokoroVoice package exposes KokoroVoiceShared (KokoroEngine,
        // Constants, VoiceConfiguration) and transitively pulls in KokoroSwift,
        // MLX, MisakiSwift, MLXUtilsLibrary.
        .package(path: "../upstream-kokoro"),
        // German text frontend for the Kartoffel engine.
        .package(path: "Packages/Dizione"),
        // Audio files with chapters and metadata, and AAC/FLAC for HTTP.
        .package(path: "Packages/AudioExport"),
        // Chapters and text of PDF and EPUB files.
        .package(path: "Packages/DocExtract"),
        .package(url: "https://github.com/hummingbird-project/hummingbird", from: "2.5.0"),
        .package(url: "https://github.com/apple/swift-argument-parser", from: "1.3.0"),
        // Hummingbird and upstream-kokoro bring the rest along. They are declared
        // because the sources import their modules, which only SwiftPM's native
        // build system forgives. The versions follow from those two.
        .package(url: "https://github.com/apple/swift-http-types", from: "1.0.0"),
        .package(url: "https://github.com/apple/swift-log", from: "1.0.0"),
        .package(url: "https://github.com/apple/swift-nio", from: "2.0.0"),
        .package(url: "https://github.com/apple/swift-nio-extras", from: "1.20.0"),
        .package(url: "https://github.com/swift-server/swift-service-lifecycle", from: "2.0.0"),
        .package(url: "https://github.com/ml-explore/mlx-swift", exact: "0.30.2"),
        .package(path: "../upstream-kokoro/LocalPackages/MisakiSwift"),
    ],
    targets: [
        // Static ONNX Runtime (CPU) for the Kartoffel engine. A fresh clone must
        // run scripts/fetch-onnxruntime.sh before building. See NOTES.md §7.
        .binaryTarget(name: "onnxruntime", path: "Vendor/onnxruntime.xcframework"),
        .executableTarget(
            name: "FreekokoSidecar",
            dependencies: [
                .product(name: "KokoroVoiceShared", package: "upstream-kokoro"),
                .product(name: "Hummingbird", package: "hummingbird"),
                .product(name: "HummingbirdCore", package: "hummingbird"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
                .product(name: "Logging", package: "swift-log"),
                .product(name: "NIOCore", package: "swift-nio"),
                .product(name: "NIOHTTPTypes", package: "swift-nio-extras"),
                .product(name: "MLX", package: "mlx-swift"),
                .product(name: "ArgumentParser", package: "swift-argument-parser"),
                .product(name: "Dizione", package: "Dizione"),
                .product(name: "AudioExport", package: "AudioExport"),
                .product(name: "DocExtract", package: "DocExtract"),
                "onnxruntime",
            ],
            path: "Sources/FreekokoSidecar"
        ),
        .testTarget(
            name: "FreekokoSidecarTests",
            dependencies: [
                "FreekokoSidecar",
                .product(name: "Hummingbird", package: "hummingbird"),
                .product(name: "HummingbirdCore", package: "hummingbird"),
                .product(name: "HummingbirdTesting", package: "hummingbird"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
                .product(name: "KokoroVoiceShared", package: "upstream-kokoro"),
                .product(name: "Logging", package: "swift-log"),
                .product(name: "MLX", package: "mlx-swift"),
                .product(name: "MisakiSwift", package: "MisakiSwift"),
                .product(name: "NIOCore", package: "swift-nio"),
                .product(name: "NIOPosix", package: "swift-nio"),
                .product(name: "ServiceLifecycle", package: "swift-service-lifecycle"),
            ],
            path: "Tests/FreekokoSidecarTests"
        ),
    ]
)
