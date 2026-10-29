import AVFoundation
import Foundation
import Speech

@MainActor
private func emit(_ fields: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(fields),
          let bytes = try? JSONSerialization.data(withJSONObject: fields) else { return }
    FileHandle.standardOutput.write(bytes)
    FileHandle.standardOutput.write(Data([0x0A]))
}

private func localeTag(_ identifier: String) -> String {
    Locale.identifier(.bcp47, from: identifier)
}

private func authorizationName(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch status {
    case .authorized: "authorized"
    case .denied: "denied"
    case .restricted: "restricted"
    case .notDetermined: "notDetermined"
    @unknown default: "unknown"
    }
}

private func microphoneName(_ status: AVAuthorizationStatus) -> String {
    switch status {
    case .authorized: "authorized"
    case .denied: "denied"
    case .restricted: "restricted"
    case .notDetermined: "notDetermined"
    @unknown default: "unknown"
    }
}

private enum InputMode: Sendable {
    case systemDefault
    case pcm(sampleRate: Double)
}

private enum AudioError: LocalizedError {
    case invalidFormat, invalidFrame, outOfOrder
    var errorDescription: String? {
        switch self {
        case .invalidFormat: "本机听写音频格式无效"
        case .invalidFrame: "本机听写音频数据无效"
        case .outOfOrder: "本机听写音频顺序不一致，请重新开始录音"
        }
    }
}

private func pcmBuffer(_ data: Data, sampleRate: Double) throws -> AVAudioPCMBuffer {
    guard sampleRate.isFinite, (8_000 ... 192_000).contains(sampleRate),
          !data.isEmpty, data.count % 4 == 0, data.count <= 32_768,
          let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate,
                                     channels: 1, interleaved: false),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 4)),
          let channel = buffer.floatChannelData?[0] else { throw AudioError.invalidFormat }
    // The wire format is explicit Float32 little endian. Decode values without
    // an unaligned raw pointer or retaining caller-owned byte storage.
    for index in 0 ..< data.count / 4 {
        let offset = index * 4
        let bits = UInt32(data[offset]) | UInt32(data[offset + 1]) << 8 |
            UInt32(data[offset + 2]) << 16 | UInt32(data[offset + 3]) << 24
        let sample = Float(bitPattern: bits)
        guard sample.isFinite else { throw AudioError.invalidFrame }
        channel[index] = sample
    }
    buffer.frameLength = AVAudioFrameCount(data.count / 4)
    return buffer
}

// Speech's appends may run on the AVAudioEngine tap callback. All app-owned
// request mutation/end operations are serialized by this lock; no await occurs
// while it is held. No audio buffer or JS environment is retained here.
private final class RecognitionInput: @unchecked Sendable {
    private let lock = NSLock()
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private var ended = false
    init() {
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = true
    }
    func startTask(_ recognizer: SFSpeechRecognizer,
                   handler: @escaping @Sendable (SFSpeechRecognitionResult?, (any Error)?) -> Void) -> SFSpeechRecognitionTask {
        lock.lock(); defer { lock.unlock() }
        return recognizer.recognitionTask(with: request, resultHandler: handler)
    }
    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock(); defer { lock.unlock() }
        if !ended { request.append(buffer) }
    }
    func endAudio() {
        lock.lock(); defer { lock.unlock() }
        if !ended { ended = true; request.endAudio() }
    }
}

@MainActor
private final class DictationSession {
    private let recognizer: SFSpeechRecognizer
    private let mode: InputMode
    private let input = RecognitionInput()
    private var engine: AVAudioEngine?
    private var task: SFSpeechRecognitionTask?
    private var latestText = ""
    private var stopping = false
    private var finished = false
    private var nextSequence = 0
    private var completion: CheckedContinuation<Void, Never>?

    init(recognizer: SFSpeechRecognizer, mode: InputMode) {
        self.recognizer = recognizer; self.mode = mode
    }

    func authorizeAndStart() async throws {
        guard recognizer.supportsOnDeviceRecognition else {
            throw NSError(domain: "REA local dictation", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "这台 Mac 暂不支持该语言的设备端语音识别"])
        }
        if SFSpeechRecognizer.authorizationStatus() != .authorized {
            let allowed = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
            }
            guard !finished else { return }
            guard allowed else { throw NSError(domain: "REA local dictation", code: 2,
                userInfo: [NSLocalizedDescriptionKey: "请在系统设置中允许语音识别权限"]) }
        }
        if case .systemDefault = mode,
           AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
            let allowed = await withCheckedContinuation { continuation in
                AVCaptureDevice.requestAccess(for: .audio) { continuation.resume(returning: $0) }
            }
            guard !finished else { return }
            guard allowed else { throw NSError(domain: "REA local dictation", code: 3,
                userInfo: [NSLocalizedDescriptionKey: "请在系统设置中允许麦克风权限"]) }
        }
        guard !finished else { return }
        guard recognizer.isAvailable else { throw NSError(domain: "REA local dictation", code: 4,
            userInfo: [NSLocalizedDescriptionKey: "当前本机语音识别器暂不可用，请稍后重试"]) }
        task = input.startTask(recognizer) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
            let isFinal = result?.isFinal == true
            let errorText = error?.localizedDescription
            // Transfer values only; do not send the SDK's result/error objects.
            Task { @MainActor [weak self] in self?.receive(text: text, isFinal: isFinal, errorText: errorText) }
        }
        if case .systemDefault = mode {
            let engine = AVAudioEngine(), node = engine.inputNode, sink = input
            let format = node.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { throw AudioError.invalidFormat }
            node.installTap(onBus: 0, bufferSize: 1024, format: format) { [sink] buffer, _ in sink.append(buffer) }
            do { try engine.start() } catch { node.removeTap(onBus: 0); task?.cancel(); throw error }
            self.engine = engine
            emit(["type": "ready", "inputMode": "system-default"])
        } else if case .pcm(let sampleRate) = mode {
            emit(["type": "ready", "inputMode": "pcm", "sampleRate": sampleRate, "channels": 1])
        }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(120))
            guard let self, !self.finished, !self.stopping else { return }
            emit(["type": "stop-requested"])
            // Let the renderer flush its final PCM frame before endAudio.
            try? await Task.sleep(for: .seconds(2))
            self.stop()
        }
    }

    func readCommands() async {
        do {
            for try await line in FileHandle.standardInput.bytes.lines {
                if line == "stop" { stop(); continue }
                if line == "cancel" { cancel(); return }
                guard case .pcm(let sampleRate) = mode, !finished, !stopping, task != nil else { continue }
                guard line.utf8.count <= 50_000, let data = line.data(using: .utf8),
                      let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      object["type"] as? String == "audio",
                      let sequence = object["sequence"] as? Int, sequence == nextSequence,
                      let encoded = object["data"] as? String, let audio = Data(base64Encoded: encoded) else {
                    fail(AudioError.outOfOrder.localizedDescription); return
                }
                do { input.append(try pcmBuffer(audio, sampleRate: sampleRate)); nextSequence += 1 }
                catch { fail(error.localizedDescription); return }
            }
            cancel()
        } catch { cancel() }
    }

    private func receive(text: String?, isFinal: Bool, errorText: String?) {
        guard !finished else { return }
        if let text, !text.isEmpty, text != latestText { latestText = text; emit(["type": "partial", "text": text]) }
        if isFinal { finish(text: latestText); return }
        if let errorText {
            if stopping && !latestText.isEmpty { finish(text: latestText) } else { fail(errorText) }
        }
    }
    private func stopAudio() {
        if let engine { engine.stop(); engine.inputNode.removeTap(onBus: 0); self.engine = nil }
        input.endAudio()
    }
    func stop() {
        guard !finished && !stopping else { return }
        stopping = true; stopAudio()
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(8))
            if let self, !self.finished { self.finish(text: self.latestText) }
        }
    }
    func cancel() {
        guard !finished else { return }
        finished = true; stopAudio(); task?.cancel()
        emit(["type": "canceled"]); completion?.resume(); completion = nil
        exit(0)
    }
    private func finish(text: String) {
        guard !finished else { return }
        finished = true; stopAudio(); task?.cancel()
        emit(text.isEmpty ? ["type": "error", "message": "没有识别到语音，请再试一次"] : ["type": "final", "text": text])
        completion?.resume(); completion = nil
        exit(text.isEmpty ? 2 : 0)
    }
    func fail(_ message: String) {
        guard !finished else { return }
        finished = true; stopAudio(); task?.cancel()
        emit(["type": "error", "message": message]); completion?.resume(); completion = nil
        exit(2)
    }
    func waitForEnd() async { if !finished { await withCheckedContinuation { completion = $0 } } }
}

@main
private struct Main {
    @MainActor
    static func main() async {
        let args = CommandLine.arguments
        if args.contains("--validate-pcm") {
            do {
                guard args.count == 4, let rate = Double(args[2]), let data = Data(base64Encoded: args[3]) else { throw AudioError.invalidFormat }
                let buffer = try pcmBuffer(data, sampleRate: rate)
                emit(["type": "validated", "frames": buffer.frameLength, "sampleRate": buffer.format.sampleRate])
            } catch { emit(["type": "error", "message": error.localizedDescription]); exit(2) }
            return
        }
        let requested = args.count > 2 ? args[2] : "zh-CN"
        let recognizer = SFSpeechRecognizer(locale: Locale(identifier: requested))
        if args.contains("--catalog") {
            var identifiers = Set(SFSpeechRecognizer.supportedLocales().map(\.identifier))
            if recognizer?.supportsOnDeviceRecognition == true { identifiers.insert(requested) }
            let languages = identifiers.compactMap { identifier -> [String: Any]? in
                guard let item = SFSpeechRecognizer(locale: Locale(identifier: identifier)), item.supportsOnDeviceRecognition else { return nil }
                return ["locale": localeTag(identifier), "nativeLocale": identifier,
                        "name": Locale.current.localizedString(forIdentifier: identifier) ?? identifier,
                        "onDeviceAvailable": true, "recognizerAvailable": item.isAvailable]
            }.sorted { ($0["locale"] as? String ?? "") < ($1["locale"] as? String ?? "") }
            var seen = Set<String>()
            emit(["type": "catalog", "languages": languages.filter { row in
                guard let tag = row["locale"] as? String else { return false }
                return seen.insert(tag).inserted
            },
                  "requiresOnDeviceRecognition": true, "inputModes": ["pcm", "system-default"]])
            return
        }
        if args.contains("--status") {
            emit(["type": "status", "speechAuthorization": authorizationName(SFSpeechRecognizer.authorizationStatus()),
                  "microphoneAuthorization": microphoneName(AVCaptureDevice.authorizationStatus(for: .audio)),
                  "recognizerAvailable": recognizer?.isAvailable == true,
                  "onDeviceAvailable": recognizer?.supportsOnDeviceRecognition == true,
                  "locale": localeTag(requested), "nativeLocale": recognizer?.locale.identifier ?? requested,
                  "inputModes": ["pcm", "system-default"]])
            return
        }
        guard let recognizer else { emit(["type": "error", "message": "当前语言没有可用的系统语音识别器"]); exit(2) }
        let mode: InputMode
        if args.contains("--stream") {
            guard args.count == 4, let rate = Double(args[3]), rate.isFinite, (8_000 ... 192_000).contains(rate) else {
                emit(["type": "error", "message": AudioError.invalidFormat.localizedDescription]); exit(2)
            }
            mode = .pcm(sampleRate: rate)
        } else if args.contains("--record") { mode = .systemDefault }
        else { emit(["type": "error", "message": "本机听写启动参数无效"]); exit(2) }
        let session = DictationSession(recognizer: recognizer, mode: mode)
        Task { @MainActor in await session.readCommands() }
        do { try await session.authorizeAndStart(); await session.waitForEnd() }
        catch { session.fail(error.localizedDescription) }
    }
}
