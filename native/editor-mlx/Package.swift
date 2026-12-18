// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "StudioEditor",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(url: "https://github.com/ml-explore/mlx-swift", exact: "0.33.1"),
        .package(url: "https://github.com/ml-explore/mlx-swift-lm", exact: "3.33.0"),
    ],
    targets: [
        .executableTarget(
            name: "studio-mlx", dependencies: [
                .product(name: "MLX", package: "mlx-swift"),
                .product(name: "MLXLLM", package: "mlx-swift-lm"),
                .product(name: "MLXLMCommon", package: "mlx-swift-lm"),
            ], path: "Sources")
    ]
)
