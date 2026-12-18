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
private func generate(_ request: Request, _ model: Qwen35Model) throws {
    guard (0...Int(Int32.max)).contains(request.id), !request.prompt.isEmpty,
        request.limit > 0, request.limit <= 1024,
        request.prompt.count + request.limit <= context,
        request.prompt.allSatisfy({ (0...248069).contains($0) })
    else { throw EngineError.invalid }
    let settings = GenerateParameters(
        maxTokens: request.limit, temperature: 0, prefill: .init(stepSize: 2048))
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
private func run(_ folder: URL) throws {
    let data = try Data(contentsOf: folder.appendingPathComponent("config.json"))
    let decoder = JSONDecoder()
    let base = try decoder.decode(BaseConfiguration.self, from: data)
    let model = try Qwen35Model(decoder.decode(Qwen35Configuration.self, from: data))
    guard model.vocabularySize == 248320 else { throw EngineError.invalid }
    try loadWeights(modelDirectory: folder, model: model,
                    perLayerQuantization: base.perLayerQuantization)
    try model.prepare()
    Memory.cacheLimit = 256 * 1024 * 1024
    try emit(["ready": true, "context": context, "backend": "mlx"])
    while let line = readLine() {
        try autoreleasepool {
            guard line.utf8.count <= 1048576 else { throw EngineError.invalid }
            let request = try decoder.decode(Request.self, from: Data(line.utf8))
            try generate(request, model)
        }
    }
}

do {
    guard CommandLine.arguments.count == 2 else { throw EngineError.invalid }
    try run(URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true))
} catch {
    // Never log the prompt, model path or reply.
    FileHandle.standardError.write(Data("On-device generation failed.\n".utf8))
    exit(1)
}
