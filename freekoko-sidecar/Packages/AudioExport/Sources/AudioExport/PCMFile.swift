import AudioToolbox
import Foundation

/// Takes mono PCM in native byte order.
protocol PCMWriter {
    func write(_ pcm: UnsafeRawBufferPointer) throws
    func close() throws
}

/// An audio file seen as mono PCM through `ExtAudioFile`.
final class PCMFile: PCMWriter {
    enum Container { case wav, flac, adts }
    enum Client {
        case int16, float32

        func description(sampleRate: Double) -> AudioStreamBasicDescription {
            let bytes: UInt32 = self == .int16 ? 2 : 4
            let kind = self == .int16 ? kAudioFormatFlagIsSignedInteger : kAudioFormatFlagIsFloat
            return AudioStreamBasicDescription(
                mSampleRate: sampleRate, mFormatID: kAudioFormatLinearPCM,
                mFormatFlags: kind | kAudioFormatFlagIsPacked,
                mBytesPerPacket: bytes, mFramesPerPacket: 1, mBytesPerFrame: bytes,
                mChannelsPerFrame: 1, mBitsPerChannel: bytes * 8, mReserved: 0)
        }
    }

    let sampleRate: Double
    private let path: String
    private let bytesPerFrame: Int
    private var file: ExtAudioFileRef?
    /// Frames of silence to add on close.
    private var padding = 0

    /// Opens a mono file in any format Core Audio reads, delivered as Int16.
    init(reading path: String) throws {
        guard FileManager.default.fileExists(atPath: path) else {
            throw ExportError(.inputNotFound, "\(path) does not exist")
        }
        func check(_ status: OSStatus) throws {
            if status != noErr { throw ExportError(.inputUnreadable, "Cannot read \(path) (\(status))") }
        }
        var file: ExtAudioFileRef?
        try check(ExtAudioFileOpenURL(URL(fileURLWithPath: path) as CFURL, &file))
        var format = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout.size(ofValue: format))
        self.file = file
        self.path = path
        bytesPerFrame = 2
        let status = ExtAudioFileGetProperty(file!, kExtAudioFileProperty_FileDataFormat, &size, &format)
        sampleRate = format.mSampleRate
        try check(status)
        guard format.mChannelsPerFrame == 1 else {
            throw ExportError(.inputUnreadable, "\(path) is not mono")
        }
        // The header is not checked by Core Audio, and converting NaN or a huge
        // rate to an integer traps.
        guard (1...1_000_000).contains(sampleRate) else {
            throw ExportError(.inputUnreadable, "\(path) has an impossible sample rate")
        }
        var client = Client.int16.description(sampleRate: sampleRate)
        try check(ExtAudioFileSetProperty(file!, kExtAudioFileProperty_ClientDataFormat, size, &client))
    }

    /// `frames` is the total that will be written.
    init(creating url: URL, as container: Container, sampleRate: Double, client: Client, frames: Int64) throws {
        self.sampleRate = sampleRate
        path = url.path
        var pcm = client.description(sampleRate: sampleRate)
        bytesPerFrame = Int(pcm.mBytesPerFrame)
        let type: AudioFileTypeID
        var format: AudioStreamBasicDescription
        switch container {
        case .wav:
            type = kAudioFileWAVEType
            format = Client.int16.description(sampleRate: sampleRate)
        case .flac, .adts:
            type = container == .flac ? kAudioFileFLACType : kAudioFileAAC_ADTSType
            format = AudioStreamBasicDescription()
            format.mSampleRate = sampleRate
            format.mFormatID = container == .flac ? kAudioFormatFLAC : kAudioFormatMPEG4AAC
            format.mFormatFlags = container == .flac ? kAppleLosslessFormatFlag_16BitSourceData : 0
            format.mChannelsPerFrame = 1
            // The FLAC encoder writes nothing, without an error, for less than
            // one packet (4608 frames unless set).
            if container == .flac, frames < 4608 {
                format.mFramesPerPacket = 256
                if frames > 0 { padding = max(0, 256 - Int(frames)) }
            }
        }
        var file: ExtAudioFileRef?
        try Self.checkWrite(ExtAudioFileCreateWithURL(
            url as CFURL, type, &format, nil, AudioFileFlags.eraseFile.rawValue, &file))
        self.file = file
        try Self.checkWrite(ExtAudioFileSetProperty(
            file!, kExtAudioFileProperty_ClientDataFormat, UInt32(MemoryLayout.size(ofValue: pcm)), &pcm))
        if container == .adts { try setBitrate(MP4Writer.nearestBitrate(to: MP4Writer.defaultBitrate, for: pcm)) }
    }

    /// Without this the encoder picks a lower rate than the MP4 path.
    private func setBitrate(_ bitrate: Int) throws {
        var converter: AudioConverterRef?
        var size = UInt32(MemoryLayout.size(ofValue: converter))
        try Self.checkWrite(ExtAudioFileGetProperty(file!, kExtAudioFileProperty_AudioConverter, &size, &converter))
        guard let converter else { throw ExportError(.encodeFailed, "No AAC converter") }
        var rate = UInt32(bitrate)
        try Self.checkWrite(AudioConverterSetProperty(converter, kAudioConverterEncodeBitRate, 4, &rate))
        // A null configuration tells the file that its converter changed.
        var config: UnsafeRawPointer?  // CFArrayRef
        try Self.checkWrite(ExtAudioFileSetProperty(
            file!, kExtAudioFileProperty_ConverterConfig, UInt32(MemoryLayout.size(ofValue: config)), &config))
    }

    deinit {
        if let file { ExtAudioFileDispose(file) }
    }

    func frameCount() throws -> Int64 {
        var frames: Int64 = 0
        var size = UInt32(MemoryLayout.size(ofValue: frames))
        let status = ExtAudioFileGetProperty(file!, kExtAudioFileProperty_FileLengthFrames, &size, &frames)
        guard status == noErr, frames > 0 else {
            throw ExportError(.inputUnreadable, "\(path) contains no audio (\(status))")
        }
        return frames
    }

    /// Frames read; 0 at the end.
    func read(into buffer: UnsafeMutableRawBufferPointer) throws -> Int {
        var frames = UInt32(buffer.count / bytesPerFrame)
        var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
            mNumberChannels: 1, mDataByteSize: UInt32(buffer.count), mData: buffer.baseAddress))
        let status = ExtAudioFileRead(file!, &frames, &list)
        guard status == noErr else {
            throw ExportError(.inputUnreadable, "Cannot read \(path) (\(status))")
        }
        return Int(frames)
    }

    /// In blocks: Core Audio counts bytes in 32 bits, and a whole recording can
    /// be larger.
    func write(_ pcm: UnsafeRawBufferPointer) throws {
        let blockSize = 32768 * bytesPerFrame
        for start in stride(from: 0, to: pcm.count, by: blockSize) {
            let block = pcm[start..<min(start + blockSize, pcm.count)]
            var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
                mNumberChannels: 1, mDataByteSize: UInt32(block.count),
                mData: UnsafeMutableRawPointer(mutating: UnsafeRawBufferPointer(rebasing: block).baseAddress)))
            try Self.checkWrite(ExtAudioFileWrite(file!, UInt32(block.count / bytesPerFrame), &list))
        }
    }

    /// Writes what the encoder still holds.
    func close() throws {
        guard let file else { return }
        try [UInt8](repeating: 0, count: padding * bytesPerFrame).withUnsafeBytes { try write($0) }
        self.file = nil
        try Self.checkWrite(ExtAudioFileDispose(file))
    }

    /// Core Audio can report success and leave a file without audio.
    static func checkReadable(_ url: URL) throws {
        do {
            _ = try PCMFile(reading: url.path).frameCount()
        } catch {
            throw ExportError(.encodeFailed, "The written file has no readable audio")
        }
    }

    private static func checkWrite(_ status: OSStatus) throws {
        if status != noErr { throw ExportError(.encodeFailed, "Cannot write audio (\(status))") }
    }
}
