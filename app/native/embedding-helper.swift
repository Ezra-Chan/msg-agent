import Foundation
import NaturalLanguage

struct EmbeddingRequest: Decodable {
    let query: String
    let texts: [String]
}

struct EmbeddingResponse: Encodable {
    let scores: [Double?]
}

func cosineSimilarity(_ left: [Double], _ right: [Double]) -> Double? {
    guard !left.isEmpty, left.count == right.count else { return nil }
    var dotProduct = 0.0
    var leftNorm = 0.0
    var rightNorm = 0.0
    for index in left.indices {
        dotProduct += left[index] * right[index]
        leftNorm += left[index] * left[index]
        rightNorm += right[index] * right[index]
    }
    guard leftNorm > 0, rightNorm > 0 else { return nil }
    return dotProduct / sqrt(leftNorm * rightNorm)
}

func preferredLanguage(for text: String) -> NLLanguage {
    if text.unicodeScalars.contains(where: { scalar in
        (0x3400...0x4DBF).contains(scalar.value) || (0x4E00...0x9FFF).contains(scalar.value)
    }) {
        return .simplifiedChinese
    }
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(text)
    return recognizer.dominantLanguage ?? .english
}

do {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    let request = try JSONDecoder().decode(EmbeddingRequest.self, from: input)
    guard let embedding = NLEmbedding.sentenceEmbedding(for: preferredLanguage(for: request.query)),
          let queryVector = embedding.vector(for: request.query) else {
        throw NSError(domain: "EmbeddingHelper", code: 1)
    }
    let scores = request.texts.map { text -> Double? in
        guard let vector = embedding.vector(for: text) else { return nil }
        return cosineSimilarity(queryVector, vector)
    }
    let output = try JSONEncoder().encode(EmbeddingResponse(scores: scores))
    FileHandle.standardOutput.write(output)
} catch {
    FileHandle.standardError.write(Data("embedding unavailable\n".utf8))
    exit(1)
}
