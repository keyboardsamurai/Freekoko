// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "AudioExport",
    platforms: [.macOS(.v15)],
    products: [.library(name: "AudioExport", targets: ["AudioExport"])],
    targets: [
        .target(name: "AudioExport"),
        .testTarget(name: "AudioExportTests", dependencies: ["AudioExport"]),
    ]
)
