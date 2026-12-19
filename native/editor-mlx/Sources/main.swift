// Inference only. Studio supplies the already templated tokens and owns the tool protocol.
// Each request starts with a fresh cache, independently of any preceding project.
import Foundation
import MLX
import MLXLLM
import MLXLMCommon

private let context = 24576
private let endOfText = 248044, endOfTurn = 248046
private struct Request: Decodable {
    let id: Int
    let prompt: [Int32]
    let limit: Int
}
private enum EngineError: Error { case invalid }
private func emit(_ value: [String: Any]) throws {
    var out = try JSONSerialization.data(withJSONObject: value)
    out.append(10)
    try FileHandle.standardOutput.write(contentsOf: out)
}
// Prefill chunking bounds the temporary work done on a long prompt. Neither the
// cache retained between allocations nor the chunk length changes the token budget.
private enum Buffers {
    case compact, balanced, fast
    var chunk: Int {
        switch self {
        case .compact: return 128
        case .balanced: return 256
        case .fast: return 2048
        }
    }
    var cacheMiB: Int {
        switch self {
        case .compact: return 16
        case .balanced: return 32
        case .fast: return 256
        }
    }
}
private func generate(_ request: Request, _ model: Qwen35Model, _ buffers: Buffers) throws {
    guard (0...Int(Int32.max)).contains(request.id), !request.prompt.isEmpty,
        request.limit > 0, request.limit <= 1024,
        request.prompt.count + request.limit <= context,
        request.prompt.allSatisfy({ (0...248069).contains($0) })
    else { throw EngineError.invalid }
    let settings = GenerateParameters(
        maxTokens: request.limit, temperature: 0, prefill: .init(stepSize: buffers.chunk))
    var iterator = try TokenIterator(
        input: LMInput(text: .init(tokens: MLXArray(request.prompt))), model: model,
        parameters: settings)
    var ids = [Int]()
    var stop = "limit"
    while let token = iterator.next() {
        if token == endOfTurn || token == endOfText {
            stop = "eos"
            break
        }
        guard (0...248069).contains(token) else { throw EngineError.invalid }
        ids.append(token)
        if ids.count >= 384 && ids.count.isMultiple(of: 128),
            ids.suffix(128).elementsEqual(ids.dropLast(128).suffix(128)),
            ids.suffix(128).elementsEqual(ids.dropLast(256).suffix(128)) {
            stop = "repeat"
            break
        }
    }
    try emit(["id": request.id, "tokens": ids, "stop": stop])
}
private func run(_ folder: URL, _ buffers: Buffers) throws {
    let data = try Data(contentsOf: folder.appendingPathComponent("config.json"))
    let decoder = JSONDecoder()
    let base = try decoder.decode(BaseConfiguration.self, from: data)
    let model = try Qwen35Model(decoder.decode(Qwen35Configuration.self, from: data))
    guard model.vocabularySize == 248320 else { throw EngineError.invalid }
    try loadWeights(modelDirectory: folder, model: model,
                    perLayerQuantization: base.perLayerQuantization)
    try model.prepare()
    Memory.cacheLimit = buffers.cacheMiB * 1024 * 1024
    try emit(["ready": true, "context": context, "backend": "mlx"])
    while let line = readLine() {
        try autoreleasepool {
            guard line.utf8.count <= 1048576 else { throw EngineError.invalid }
            let request = try decoder.decode(Request.self, from: Data(line.utf8))
            try generate(request, model, buffers)
        }
    }
}

do {
    let args = CommandLine.arguments
    guard args.count == 2 || args.count == 3 else { throw EngineError.invalid }
    let buffers: Buffers
    if args.count == 2 { buffers = .balanced }
    else if args[2] == "--compact" { buffers = .compact }
    else if args[2] == "--fast" { buffers = .fast }
    else { throw EngineError.invalid }
    try run(URL(fileURLWithPath: args[1], isDirectory: true), buffers)
} catch {
    // Never log the prompt, model path or reply.
    FileHandle.standardError.write(Data("On-device generation failed.\n".utf8))
    exit(1)
}
