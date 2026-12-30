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
                .product(name: "HummingbirdTesting", package: "hummingbird"),
            ],
            path: "Tests/FreekokoSidecarTests"
        ),
    ]
)
