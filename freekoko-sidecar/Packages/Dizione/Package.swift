// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Dizione",
    platforms: [.macOS(.v15)],
    products: [.library(name: "Dizione", targets: ["Dizione"])],
    targets: [
        .target(name: "Dizione"),
        // Fixtures are read through #filePath, so they are not bundled.
        .testTarget(name: "DizioneTests", dependencies: ["Dizione"], exclude: ["Fixtures"]),
    ]
)
