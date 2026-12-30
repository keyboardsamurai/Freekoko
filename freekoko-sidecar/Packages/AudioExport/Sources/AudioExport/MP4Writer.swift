import AVFoundation
import ImageIO
import UniformTypeIdentifiers

/// AAC in an MP4 container with iTunes metadata and a QuickTime chapter track.
final class MP4Writer: PCMWriter {
    static let defaultBitrate = 64000

    private let writer: AVAssetWriter
    private let audio: AVAssetWriterInput
    private let audioFormat: CMFormatDescription
    private let timescale: CMTimeScale
    private var position: Int64 = 0
    private var text: AVAssetWriterInput?
    private var pendingTitles: ArraySlice<CMSampleBuffer> = []

    init(job: Manifest, url: URL, timeline: Timeline, chapters: [Chapter]) throws {
        writer = try AVAssetWriter(outputURL: url, fileType: .m4a)
        writer.metadata = try Self.metadata(for: job)
        timescale = CMTimeScale(timeline.sampleRate)

        let pcm = PCMFile.Client.int16.description(sampleRate: timeline.sampleRate)
        audioFormat = try CMAudioFormatDescription(audioStreamBasicDescription: pcm)
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: timeline.sampleRate,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: try Self.nearestBitrate(to: job.bitrate ?? Self.defaultBitrate, for: pcm),
        ]
        // Unsupported settings raise an Objective-C exception below.
        guard writer.canApply(outputSettings: settings, forMediaType: .audio) else {
            throw ExportError(.encodeFailed, "AAC does not support \(Int(timeline.sampleRate)) Hz")
        }
        audio = AVAssetWriterInput(mediaType: .audio, outputSettings: settings)
        if let language = job.language { Self.setLanguage(language, of: audio) }
        writer.add(audio)

        if !chapters.isEmpty {
            let format = try Self.textFormat()
            let ends = chapters.dropFirst().map(\.start) + [timeline.frames]
            pendingTitles = try zip(chapters, ends).map { chapter, end in
                try Self.sample(
                    Self.textSample(chapter.title), format: format, count: 1,
                    start: CMTime(value: chapter.start, timescale: timescale),
                    duration: CMTime(value: end - chapter.start, timescale: timescale))
            }[...]
            let text = AVAssetWriterInput(mediaType: .text, outputSettings: nil, sourceFormatHint: format)
            text.marksOutputTrackAsEnabled = false
            // Readers look chapters up by the user's languages and skip "und".
            let system = Locale.preferredLanguages.first.flatMap { Locale.Language(identifier: $0).languageCode?.identifier }
            Self.setLanguage(job.language ?? system ?? "en", of: text)
            writer.add(text)
            audio.addTrackAssociation(withTrackOf: text, type: AVAssetTrack.AssociationType.chapterList.rawValue)
            self.text = text
        }
        guard writer.startWriting() else { throw failure() }
        writer.startSession(atSourceTime: .zero)
    }

    deinit {
        if writer.status == .writing { writer.cancelWriting() }
    }

    func write(_ pcm: UnsafeRawBufferPointer) throws {
        let frames = pcm.count / 2
        let buffer = try Self.sample(
            Data(pcm), format: audioFormat, count: frames,
            start: CMTime(value: position, timescale: timescale),
            duration: CMTime(value: 1, timescale: timescale))
        try wait { audio.isReadyForMoreMediaData }
        guard audio.append(buffer) else { throw failure() }
        position += Int64(frames)
    }

    func close() throws {
        audio.markAsFinished()
        try wait { text == nil }
        let done = DispatchSemaphore(value: 0)
        writer.finishWriting { done.signal() }
        done.wait()
        guard writer.status == .completed else { throw failure() }
    }

    /// The writer interleaves the tracks and holds one back until the other
    /// catches up, so waiting for either must keep feeding the titles.
    private func wait(until ready: () -> Bool) throws {
        while true {
            try feedTitles()
            if ready() { return }
            guard writer.status == .writing else { throw failure() }
            try AudioExport.checkInterrupted()
            usleep(500)
        }
    }

    private func feedTitles() throws {
        while let text, text.isReadyForMoreMediaData {
            if let next = pendingTitles.popFirst() {
                guard text.append(next) else { throw failure() }
            } else {
                text.markAsFinished()
                self.text = nil
            }
        }
    }

    private func failure() -> ExportError {
        ExportError(.encodeFailed, writer.error?.localizedDescription ?? "The encoder stopped")
    }

    // MARK: - Settings

    private static func setLanguage(_ tag: String, of input: AVAssetWriterInput) {
        input.languageCode = Locale.Language(identifier: tag).languageCode?.identifier(.alpha3)
        input.extendedLanguageTag = tag
    }

    /// The encoder accepts a short list per sample rate, up to 64 kbps for
    /// 24 kHz mono, and raises on anything else.
    static func nearestBitrate(to wanted: Int, for pcm: AudioStreamBasicDescription) throws -> Int {
        var source = pcm
        var target = AudioStreamBasicDescription()
        target.mFormatID = kAudioFormatMPEG4AAC
        target.mSampleRate = pcm.mSampleRate
        target.mChannelsPerFrame = 1
        var converter: AudioConverterRef?
        var size: UInt32 = 0
        guard AudioConverterNew(&source, &target, &converter) == noErr, let converter else {
            throw ExportError(.encodeFailed, "AAC does not support \(Int(pcm.mSampleRate)) Hz")
        }
        defer { AudioConverterDispose(converter) }
        func check(_ status: OSStatus) throws {
            if status != noErr { throw ExportError(.encodeFailed, "Cannot read the AAC bitrates (\(status))") }
        }
        try check(AudioConverterGetPropertyInfo(converter, kAudioConverterApplicableEncodeBitRates, &size, nil))
        var ranges = [AudioValueRange](
            repeating: AudioValueRange(), count: Int(size) / MemoryLayout<AudioValueRange>.stride)
        try check(AudioConverterGetProperty(converter, kAudioConverterApplicableEncodeBitRates, &size, &ranges))
        // The list is padded with zeros.
        let rates = ranges.map { Int($0.mMaximum) }.filter { $0 > 0 }
        guard let best = rates.min(by: { ($0 - wanted).magnitude < ($1 - wanted).magnitude }) else {
            throw ExportError(.encodeFailed, "No AAC bitrate for \(Int(pcm.mSampleRate)) Hz")
        }
        return best
    }

    private static func metadata(for job: Manifest) throws -> [AVMetadataItem] {
        func item(_ identifier: AVMetadataIdentifier, _ value: any NSCopying & NSObjectProtocol, _ type: CFString)
            -> AVMetadataItem
        {
            let item = AVMutableMetadataItem()
            item.identifier = identifier
            item.value = value
            item.dataType = type as String
            return item
        }
        var items: [AVMetadataItem] = []
        if let title = job.title, !title.isEmpty {
            items.append(item(.iTunesMetadataSongName, title as NSString, kCMMetadataBaseDataType_UTF8))
        }
        if let author = job.author, !author.isEmpty {
            items.append(item(.iTunesMetadataArtist, author as NSString, kCMMetadataBaseDataType_UTF8))
        }
        if let cover = job.cover {
            let (data, type) = try artwork(at: cover)
            items.append(item(.iTunesMetadataCoverArt, data as NSData, type))
        }
        return items
    }

    /// iTunes artwork is JPEG or PNG; anything else ImageIO reads becomes JPEG.
    private static func artwork(at path: String) throws -> (Data, CFString) {
        let unreadable = ExportError(.coverUnreadable, "\(path) is not a readable image")
        guard let data = FileManager.default.contents(atPath: path),
            let source = CGImageSourceCreateWithData(data as CFData, nil),
            let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
        else { throw unreadable }
        switch CGImageSourceGetType(source) as String? {
        case UTType.jpeg.identifier: return (data, kCMMetadataBaseDataType_JPEG)
        case UTType.png.identifier: return (data, kCMMetadataBaseDataType_PNG)
        default:
            // Only this path decodes. A TIFF of 124 bytes can claim gigabytes of pixels.
            guard image.width <= 500_000_000 / max(1, image.height) else {
                throw ExportError(.coverUnreadable, "\(path) is too large: \(image.width) × \(image.height) pixels")
            }
            let jpeg = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(
                jpeg, UTType.jpeg.identifier as CFString, 1, nil)
            else { throw unreadable }
            CGImageDestinationAddImage(destination, image, nil)
            guard CGImageDestinationFinalize(destination) else { throw unreadable }
            return (jpeg as Data, kCMMetadataBaseDataType_JPEG)
        }
    }

    // MARK: - Samples

    /// A tx3g sample: big-endian byte count, then UTF-8.
    private static func textSample(_ title: String) -> Data {
        var title = title
        while title.utf8.count > 1024 { title = String(title.prefix(title.count / 2)) }
        return withUnsafeBytes(of: UInt16(title.utf8.count).bigEndian) { Data($0) } + Data(title.utf8)
    }

    /// The smallest tx3g description Core Media accepts. Nothing is drawn.
    private static func textFormat() throws -> CMFormatDescription {
        let black: [CFString: Any] = [
            kCMTextFormatDescriptionColor_Red: 0, kCMTextFormatDescriptionColor_Green: 0,
            kCMTextFormatDescriptionColor_Blue: 0, kCMTextFormatDescriptionColor_Alpha: 0,
        ]
        let box: [CFString: Any] = [
            kCMTextFormatDescriptionRect_Top: 0, kCMTextFormatDescriptionRect_Left: 0,
            kCMTextFormatDescriptionRect_Bottom: 0, kCMTextFormatDescriptionRect_Right: 0,
        ]
        let style: [CFString: Any] = [
            kCMTextFormatDescriptionStyle_StartChar: 0, kCMTextFormatDescriptionStyle_EndChar: 0,
            kCMTextFormatDescriptionStyle_Font: 1, kCMTextFormatDescriptionStyle_FontFace: 0,
            kCMTextFormatDescriptionStyle_FontSize: 0, kCMTextFormatDescriptionStyle_ForegroundColor: black,
        ]
        let extensions: [CFString: Any] = [
            kCMTextFormatDescriptionExtension_DisplayFlags: 0,
            kCMTextFormatDescriptionExtension_BackgroundColor: black,
            kCMTextFormatDescriptionExtension_DefaultTextBox: box,
            kCMTextFormatDescriptionExtension_HorizontalJustification: 0,
            kCMTextFormatDescriptionExtension_VerticalJustification: 0,
            kCMTextFormatDescriptionExtension_DefaultStyle: style,
            kCMTextFormatDescriptionExtension_FontTable: ["1": "Sans-Serif"],
        ]
        var format: CMFormatDescription?
        let status = CMFormatDescriptionCreate(
            allocator: nil, mediaType: kCMMediaType_Text, mediaSubType: kCMTextFormatType_3GText,
            extensions: extensions as CFDictionary, formatDescriptionOut: &format)
        guard let format else { throw ExportError(.encodeFailed, "No chapter text format (\(status))") }
        return format
    }

    /// `duration` is that of one of the `count` equally sized samples in `data`.
    private static func sample(
        _ data: Data, format: CMFormatDescription, count: Int, start: CMTime, duration: CMTime
    ) throws -> CMSampleBuffer {
        let block = try CMBlockBuffer(length: data.count, flags: .assureMemoryNow)
        try data.withUnsafeBytes { try block.replaceDataBytes(with: $0) }
        return try CMSampleBuffer(
            dataBuffer: block, formatDescription: format, numSamples: count,
            sampleTimings: [CMSampleTimingInfo(
                duration: duration, presentationTimeStamp: start, decodeTimeStamp: .invalid)],
            sampleSizes: [data.count / count])
    }
}
