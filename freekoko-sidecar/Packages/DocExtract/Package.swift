// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "DocExtract",
    platforms: [.macOS(.v15)],
    products: [.library(name: "DocExtract", targets: ["DocExtract"])],
    dependencies: [
        // Same URL and version the sidecar already resolves through MLXUtilsLibrary.
        .package(url: "https://github.com/weichsel/ZIPFoundation.git", from: "0.9.20"),
    ],
    targets: [
        .target(name: "SafeXML"),
        .target(
            name: "DocExtract",
            dependencies: ["SafeXML", .product(name: "ZIPFoundation", package: "ZIPFoundation")]),
        .testTarget(
            name: "DocExtractTests",
            dependencies: ["DocExtract", .product(name: "ZIPFoundation", package: "ZIPFoundation")]),
    ]
)
