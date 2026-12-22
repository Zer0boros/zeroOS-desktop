import Foundation
import Speech
import AVFoundation

private func speechFailure(_ message: String) -> NSError { NSError(domain:"ZER0Dictation",code:1,userInfo:[NSLocalizedDescriptionKey:message]) }
@MainActor final class LocalDictation {
    var onPartial: (([String:Any])->Void)?
    var onCaptureEnded: ((String)->Void)?
    private var gate=CaptureGate()
    private let recognizer=SFSpeechRecognizer(locale:Locale(identifier:DictationPolicy.locale))
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognition: SFSpeechRecognitionTask?
    private var tapInstalled=false
    private var final: Result<[String:Any],Error>?
    private var completion: ((Result<[String:Any],Error>)->Void)?
    private var timer: Task<Void,Never>?
    private var permissionsPending=false
    private static func microphone() -> String {
        switch AVCaptureDevice.authorizationStatus(for:.audio) { case .authorized:return "authorized";case .notDetermined:return "notDetermined";case .denied:return "denied";case .restricted:return "restricted";@unknown default:return "unavailable" }
    }
    private static func speech() -> String {
        switch SFSpeechRecognizer.authorizationStatus() { case .authorized:return "authorized";case .notDetermined:return "notDetermined";case .denied:return "denied";case .restricted:return "restricted";@unknown default:return "unavailable" }
    }
    func capabilities() -> [String:Any] {
        DictationPolicy.capability(onDevice:recognizer?.supportsOnDeviceRecognition == true,
            localeSupported:SFSpeechRecognizer.supportedLocales().contains { $0.identifier.replacingOccurrences(of:"_",with:"-") == DictationPolicy.locale },
            serviceAvailable:recognizer?.isAvailable == true,microphone:Self.microphone(),speech:Self.speech())
    }
    func begin(_ id: String) async throws -> [String:Any] {
        guard !permissionsPending else { throw speechFailure("A permission response is pending. Click again after it settles.") }
        let capability=capabilities()
        guard capability["available"] as? Bool == true else { throw speechFailure(capability["reason"] as? String ?? "Offline recognition unavailable.") }
        guard let version=gate.reserve(id) else { throw speechFailure("Capture already active or this identity was retired.") }
        permissionsPending=true
        defer { permissionsPending=false }
        if Self.speech() == "notDetermined" { _ = await withCheckedContinuation { continuation in SFSpeechRecognizer.requestAuthorization { continuation.resume(returning:$0) } } }
        guard gate.current(id,version) else { throw speechFailure("Capture cancelled while permission was pending. Click again after approval.") }
        guard Self.speech() == "authorized" else { cancelAll();throw speechFailure("Speech permission denied or restricted. No microphone capture started.") }
        if Self.microphone() == "notDetermined" { _ = await withCheckedContinuation { continuation in AVCaptureDevice.requestAccess(for:.audio) { continuation.resume(returning:$0) } } }
        guard gate.current(id,version) else { throw speechFailure("Capture cancelled while permission was pending. Click again after approval.") }
        let observed=capabilities()
        guard observed["available"] as? Bool == true, Self.microphone() == "authorized", Self.speech() == "authorized", let recognizer, recognizer.supportsOnDeviceRecognition else {
            cancelAll();throw speechFailure(observed["reason"] as? String ?? "Local microphone/speech permission unavailable.")
        }
        let audio=AVAudioEngine(),bufferRequest=SFSpeechAudioBufferRecognitionRequest()
        bufferRequest.requiresOnDeviceRecognition=true // Never create a recognition task without verified offline support.
        bufferRequest.shouldReportPartialResults=true
        bufferRequest.taskHint = .dictation
        engine=audio;request=bufferRequest;final=nil
        let input=audio.inputNode,format=input.outputFormat(forBus:0)
        guard format.sampleRate > 0, format.channelCount > 0 else { cancelAll();throw speechFailure("Native microphone input unavailable.") }
        input.installTap(onBus:0,bufferSize:1024,format:format) { buffer,_ in bufferRequest.append(buffer) }
        tapInstalled=true
        recognition=recognizer.recognitionTask(with:bufferRequest) { [weak self] result,error in
            let text=result?.bestTranscription.formattedString,isFinal=result?.isFinal == true
            Task { @MainActor [weak self] in
                guard let self, self.gate.current(id,version), self.final == nil else { return }
                if isFinal, let text {
                    self.stopAudio()
                    self.settle(text.utf16.count<=8192 ? .success(["captureId":id,"text":text,"language":DictationPolicy.locale,"providerId":DictationPolicy.provider,"warnings":[]]) : .failure(speechFailure("Transcript exceeded the local input bound. Dictate a shorter segment.")))
                } else if error != nil { self.stopAudio();self.settle(.failure(speechFailure("Dictation didn't work. Try again."))) }
                else if let text, let partial=self.gate.partial(id,version,text:text) { self.onPartial?(partial) }
            }
        }
        do { audio.prepare();try audio.start() } catch { cancelAll();throw speechFailure("Native microphone capture could not start.") }
        timer=Task { [weak self] in
            try? await Task.sleep(nanoseconds:60_000_000_000)
            guard !Task.isCancelled, let self, self.gate.current(id,version) else { return }
            self.stopAudio();self.settle(.failure(speechFailure("The 60-second local capture limit ended this capture. Click again for another segment.")));self.request?.endAudio();self.recognition?.cancel()
        }
        return ["captureId":id,"recording":true]
    }
    func finish(_ id: String) async throws -> [String:Any] {
        guard gate.id == id else { throw speechFailure("Capture is no longer current.") }
        if permissionsPending { cancelAll();throw speechFailure("Stopped before permission/capture was ready. Click again after approval.") }
        stopAudio()
        if let final { retire();return try final.get() }
        guard completion == nil, let request, let recognition else { throw speechFailure("Capture finish already pending or unavailable.") }
        request.endAudio();recognition.finish()
        let version=gate.generation
        timer?.cancel()
        return try await withCheckedThrowingContinuation { continuation in
            completion={ continuation.resume(with:$0) }
            timer=Task { [weak self] in
                try? await Task.sleep(nanoseconds:12_000_000_000)
                guard !Task.isCancelled, let self, self.gate.current(id,version) else { return }
                self.settle(.failure(speechFailure("Local speech processing timed out. Draft unchanged.")))
            }
        }
    }
    func cancel(_ id: String) throws -> [String:Any] {
        guard DictationPolicy.validID(id) else { throw speechFailure("Capture identity unavailable.") }
        if gate.id == id { cancelAll() } else { _ = gate.cancel(id) }
        return ["captureId":id,"cancelled":true]
    }
    func cancelAll() { stopAudio();let callback=completion;completion=nil;retire();callback?(.failure(speechFailure("Capture cancelled. Audio stopped; late results discarded."))) }
    private func stopAudio() { if tapInstalled { engine?.inputNode.removeTap(onBus:0);tapInstalled=false };engine?.stop() }
    private func retire() { timer?.cancel();timer=nil;recognition?.cancel();recognition=nil;request?.endAudio();request=nil;engine=nil;final=nil;gate.retire() }
    private func settle(_ result: Result<[String:Any],Error>) {
        guard final == nil else { return }
        timer?.cancel();timer=nil
        if let callback=completion { completion=nil;retire();callback(result) } else { final=result;if let id=gate.id { onCaptureEnded?(id) } }
    }
}
