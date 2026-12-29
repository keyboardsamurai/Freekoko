import Accelerate
import Foundation

/// Fallback for words that no table knows: letters in, phones out, one forward pass per word.
/// Letter embedding, residual convolutions, bidirectional GRU, linear layer, greedy CTC decoding.
struct NeuralG2P: Sendable {
    private struct Settings: Decodable {
        var width, hidden, convs, kernel, layers, slots: Int
        var letters: String
        var symbols: [String]
    }

    /// Row-major. Weights are stored transposed (inputs × outputs), so a layer is `x · weights`.
    private struct Matrix {
        var rows, columns: Int
        var values: [Float]

        init(rows: Int, columns: Int, values: [Float]? = nil) {
            (self.rows, self.columns) = (rows, columns)
            self.values = values ?? [Float](repeating: 0, count: rows * columns)
        }
    }

    private struct Convolution {
        var normWeight, normBias, bias: [Float]
        var kernels: [Matrix]
    }

    private struct GRU {
        var inputWeights, stateWeights: Matrix
        var inputBias, stateBias: [Float]
    }

    private let letters: [Unicode.Scalar: Int]
    private let labels: [Phone]
    private let width, slots: Int
    private let embedding, slot: [Float]
    private let convolutions: [Convolution]
    private let layers: [(forward: GRU, backward: GRU)]
    private let outputWeights: Matrix
    private let outputBias: [Float]

    /// `directory` holds `g2p.json` and `g2p.npz`.
    init(directory: URL) throws {
        let settings = try JSONDecoder().decode(
            Settings.self, from: Data(contentsOf: directory.appending(path: "g2p.json")))
        let alphabet = Array(settings.letters.unicodeScalars)
        // The archive checks that the arrays have these sizes; the bounds keep the arithmetic from overflowing.
        guard (0...64).contains(settings.convs), Set(alphabet).count == alphabet.count,
            [settings.width, settings.hidden, settings.kernel, settings.layers, settings.slots]
                .allSatisfy((1...4096).contains)
        else { throw DataError("g2p.json: bad settings") }
        let archive = try NumpyArchive(contentsOf: directory.appending(path: "g2p.npz"))
        let (width, hidden) = (settings.width, settings.hidden)

        func weights(_ name: String, inputs: Int, outputs: Int) throws -> Matrix {
            let source = try archive.array(name, shape: [outputs, inputs])
            var matrix = Matrix(rows: inputs, columns: outputs)
            vDSP_mtrans(source, 1, &matrix.values, 1, vDSP_Length(inputs), vDSP_Length(outputs))
            return matrix
        }
        func gru(_ suffix: String, inputs: Int) throws -> GRU {
            GRU(
                inputWeights: try weights("gru__weight_ih_\(suffix)", inputs: inputs, outputs: 3 * hidden),
                stateWeights: try weights("gru__weight_hh_\(suffix)", inputs: hidden, outputs: 3 * hidden),
                inputBias: try archive.array("gru__bias_ih_\(suffix)", shape: [3 * hidden]),
                stateBias: try archive.array("gru__bias_hh_\(suffix)", shape: [3 * hidden]))
        }

        letters = Dictionary(uniqueKeysWithValues: alphabet.enumerated().map { ($1, $0 + 1) })
        labels = try settings.symbols.map { symbol in
            let phones = try Phone.parse(symbol)
            guard phones.count == 1 else { throw DataError("g2p.json: bad symbol \(symbol)") }
            return phones[0]
        }
        self.width = width
        slots = settings.slots
        embedding = try archive.array("embed__weight", shape: [alphabet.count + 1, width])
        slot = try archive.array("slot", shape: [slots, width])
        convolutions = try (0..<settings.convs).map { block in
            let kernel = settings.kernel
            let source = try archive.array("convs__\(block)__weight", shape: [width, width, kernel])
            return Convolution(
                normWeight: try archive.array("norms__\(block)__weight", shape: [width]),
                normBias: try archive.array("norms__\(block)__bias", shape: [width]),
                bias: try archive.array("convs__\(block)__bias", shape: [width]),
                kernels: (0..<kernel).map { k in
                    var matrix = Matrix(rows: width, columns: width)
                    for output in 0..<width {
                        for input in 0..<width {
                            matrix.values[input * width + output] = source[(output * width + input) * kernel + k]
                        }
                    }
                    return matrix
                })
        }
        layers = try (0..<settings.layers).map { layer in
            let inputs = layer == 0 ? width : 2 * hidden
            return (try gru("l\(layer)", inputs: inputs), try gru("l\(layer)_reverse", inputs: inputs))
        }
        outputWeights = try weights("out__weight", inputs: 2 * hidden, outputs: labels.count + 1)
        outputBias = try archive.array("out__bias", shape: [labels.count + 1])
    }

    /// Empty when the word has no letter the model knows, or when the model predicts only blanks.
    func predict(_ word: String) -> [Phone] {
        let ids = spellable(word).compactMap { letters[$0] }
        guard !ids.isEmpty else { return [] }
        let scores = scores(ids)
        var phones: [Phone] = []
        var previous = 0
        for step in 0..<scores.rows {
            var best: Float = 0
            var index: vDSP_Length = 0
            scores.values.withUnsafeBufferPointer {
                vDSP_maxvi($0.baseAddress! + step * scores.columns, 1, &best, &index, vDSP_Length(scores.columns))
            }
            let label = Int(index)
            if label != previous, label != 0 { phones.append(labels[label - 1]) }
            previous = label
        }
        return phones
    }

    /// Lower-case letters of the model's alphabet; accents it does not know are stripped.
    private func spellable(_ word: String) -> ArraySlice<Unicode.Scalar> {
        let scalars = word.lowercased().precomposedStringWithCanonicalMapping.unicodeScalars.flatMap { scalar in
            letters[scalar] != nil
                ? [scalar]
                : String(scalar).decomposedStringWithCompatibilityMapping.unicodeScalars.filter { letters[$0] != nil }
        }
        let start = scalars.firstIndex { $0 != "'" } ?? scalars.endIndex
        let end = scalars.lastIndex { $0 != "'" }.map { $0 + 1 } ?? start
        return scalars[start..<end]
    }

    /// Unnormalised label scores, one row per slot of each letter. Label 0 is the CTC blank.
    private func scores(_ ids: [Int]) -> Matrix {
        var x = Matrix(
            rows: ids.count * slots, columns: width,
            values: ids.flatMap { id in
                (0..<slots).flatMap {
                    vDSP.add(embedding[id * width..<(id + 1) * width], slot[$0 * width..<($0 + 1) * width])
                }
            })
        for convolution in convolutions { Self.addConvolution(convolution, to: &x) }
        for layer in layers {
            let hidden = layer.forward.stateWeights.rows
            var output = Matrix(rows: x.rows, columns: 2 * hidden)
            Self.run(layer.forward, x, into: &output, column: 0, order: Array(0..<x.rows))
            Self.run(layer.backward, x, into: &output, column: hidden, order: (0..<x.rows).reversed())
            x = output
        }
        return Self.linear(x, outputWeights, bias: outputBias)
    }

    private static func linear(_ x: Matrix, _ weights: Matrix, bias: [Float]) -> Matrix {
        var output = Matrix(rows: x.rows, columns: weights.columns)
        vDSP_mmul(
            x.values, 1, weights.values, 1, &output.values, 1,
            vDSP_Length(x.rows), vDSP_Length(weights.columns), vDSP_Length(x.columns))
        output.values.withUnsafeMutableBufferPointer { values in
            for row in 0..<x.rows {
                let start = values.baseAddress! + row * weights.columns
                vDSP_vadd(start, 1, bias, 1, start, 1, vDSP_Length(weights.columns))
            }
        }
        return output
    }

    /// x += relu(conv(layerNorm(x))), zero-padded to keep the length.
    private static func addConvolution(_ convolution: Convolution, to x: inout Matrix) {
        let width = x.columns
        let pad = convolution.kernels.count / 2
        var padded = [Float](repeating: 0, count: (x.rows + 2 * pad) * width)
        for row in 0..<x.rows {
            let values = x.values[row * width..<(row + 1) * width]
            let mean = vDSP.mean(values)
            let centered = vDSP.add(-mean, values)
            let scale = 1 / (vDSP.meanSquare(centered) + 1e-5).squareRoot()
            let start = (row + pad) * width
            padded.replaceSubrange(
                start..<start + width,
                with: vDSP.add(
                    vDSP.multiply(vDSP.multiply(scale, centered), convolution.normWeight), convolution.normBias))
        }
        var sum = [Float](repeating: 0, count: x.values.count)
        var product = sum
        for (k, kernel) in convolution.kernels.enumerated() {
            padded.withUnsafeBufferPointer {
                vDSP_mmul(
                    $0.baseAddress! + k * width, 1, kernel.values, 1, &product, 1,
                    vDSP_Length(x.rows), vDSP_Length(width), vDSP_Length(width))
            }
            vDSP.add(sum, product, result: &sum)
        }
        for row in 0..<x.rows {
            let range = row * width..<(row + 1) * width
            let activation = vDSP.threshold(
                vDSP.add(sum[range], convolution.bias), to: 0, with: .zeroFill)
            x.values.replaceSubrange(range, with: vDSP.add(x.values[range], activation))
        }
    }

    /// Gate order is reset, update, candidate. The reset gate applies after the recurrent product, bias included.
    private static func run(_ gru: GRU, _ x: Matrix, into output: inout Matrix, column: Int, order: [Int]) {
        let size = gru.stateWeights.rows
        let inputs = linear(x, gru.inputWeights, bias: gru.inputBias)
        var state = Matrix(rows: 1, columns: size)
        for step in order {
            let recurrent = linear(state, gru.stateWeights, bias: gru.stateBias).values
            let input = inputs.values[step * 3 * size..<(step + 1) * 3 * size]
            // sigmoid(a) = 1 / (1 + exp(-a)), for both gates at once
            let gates = vForce.reciprocal(
                vDSP.add(1, vForce.exp(vDSP.negative(vDSP.add(input.prefix(2 * size), recurrent.prefix(2 * size))))))
            let (reset, update) = (gates[..<size], gates[size...])
            let candidate = vForce.tanh(
                vDSP.add(input.suffix(size), vDSP.multiply(reset, recurrent.suffix(size))))
            // (1 - update) * candidate + update * state
            state.values = vDSP.add(candidate, vDSP.multiply(update, vDSP.subtract(state.values, candidate)))
            let start = step * output.columns + column
            output.values.replaceSubrange(start..<start + size, with: state.values)
        }
    }
}
