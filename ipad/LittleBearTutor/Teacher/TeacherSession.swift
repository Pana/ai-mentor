import AVFoundation
import Foundation
import UIKit
import SwiftUI

/// The mic level for the bear's ring. Kept apart from `TeacherSession` so 20 updates a second redraw only the ring.
@MainActor final class VoiceLevel: ObservableObject {
    @Published var value: Float = 0
}

/// One voice-teacher conversation over `/v1/teacher` (protocol `littlebear.teacher.v1`, see `server/src/teacher.mjs`).
///
/// The server streams a reply as segments: words to say plus whiteboard ops. A segment's ops are applied when
/// that segment starts playing, and the next segment starts when the last of its audio has been heard, so the
/// drawing follows the voice. Without server TTS a segment stays on screen for a time based on its length.
///
/// Every sentence the child sends carries a `turn` number that the server echoes. A reply is shown only if it
/// answers the latest turn and the child has not interrupted since; anything else is cancelled by its id.
///
/// Talking over the bear pauses it rather than cancelling: the reply is held while the child's words are recognized.
/// Once there are words the reply is cancelled; if nothing was said (a cough, a door, echo) the bear says the
/// interrupted segment again from its start and carries on.
///
/// Asked to look at the child's paper, the teacher says one segment marked `photo`. Once it has been heard the view
/// shows the camera and counts down (`phase == .camera`); the photo goes up as `input.image`, and the server has it
/// read before the teacher answers.
///
/// Voiceprint (声纹): when a parent turned on 只听孩子的声音 and the child has not enrolled yet, the conversation starts
/// with the child reading three sentences (`phase == .enrolling`). After that the server drops sentences in another
/// voice (`input.rejected`) the way noise is dropped.
@MainActor final class TeacherSession: ObservableObject {
    enum Phase: Equatable {
        case connecting, listening, hearing, thinking, speaking, ended
        /// The teacher asked to see the child's paper: the camera is up and counting down.
        case camera
        /// The child reads sentences so the bear learns their voice (`enrollment`).
        case enrolling
        case failed(String)
    }

    /// Teaching the bear the child's voice: which sentence to read and how it went.
    struct Enrollment: Equatable {
        var sentences: [String] = []
        var needed = 3
        /// Sentences read well so far.
        var count = 0
        /// The mic hears the child reading.
        var reading = false
        /// The sentence was sent; the server is checking it.
        var checking = false
        var hint: String?
        var sentence: String { sentences.isEmpty ? "" : sentences[min(count, sentences.count - 1)] }
    }

    @Published private(set) var phase: Phase = .connecting
    @Published private(set) var elements: [BoardElement] = []
    @Published private(set) var focus: BoardFocus?
    /// What the teacher is saying now.
    @Published private(set) var caption = ""
    /// What the child said (interim while speaking).
    @Published private(set) var heard = ""
    /// The teacher asked a question and is waiting for the answer.
    @Published private(set) var awaitingAnswer = false
    /// The server recognizes speech; otherwise only typed input works.
    @Published private(set) var voiceInput = false
    @Published private(set) var notice: String?
    /// The teacher has said goodbye (the child asked to stop): the view closes itself.
    @Published private(set) var finished = false
    /// A photo was sent and the teacher is reading it.
    @Published private(set) var looking = false
    /// The last photo the child took for the teacher, shown beside what they said.
    @Published private(set) var photo: UIImage?
    /// While `phase == .enrolling`.
    @Published private(set) var enrollment: Enrollment?
    @Published var muted = false {
        didSet {
            audio.muted = muted
            if muted, phase == .hearing { cancelHearing() }
            if muted, enrollment?.reading == true {
                send(["type": "input.audio.cancel"])
                enrollment?.reading = false
            }
        }
    }
    /// The parent turned on voiceprint and the child has not enrolled: enroll once the mic is up.
    private var wantsEnrollment = false
    let voiceLevel = VoiceLevel()

    private struct Segment {
        var speech: String
        var ops: [[String: Any]]
        var awaits: Bool
        var ends = false
        var photo = false
        var chunks: [Data] = []
        /// Every chunk received, so a paused segment can be said again.
        var all: [Data] = []
        var audioDone = false
        var hasAudio = false
        /// Some of its audio was actually queued on the speaker.
        var played = false
        var waiting = false
        var waited = false
    }

    private let audio = TeacherAudio()
    private var socket: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var waitTask: Task<Void, Never>?
    /// The last sentence sent, and the first one whose reply is still wanted.
    private var turn = 0
    private var minTurn = 0
    private var response = -1
    private var segments: [Int: Segment] = [:]
    private var presenting: Int?
    private var nextIndex = 0
    private var outstanding = 0
    private var responseDone = false
    /// Segments of this reply that began playing: what the child heard and saw.
    private var started = 0
    private var playbackToken = 0
    /// The turn of a reply paused because the child may be talking over it, until words are heard.
    private var heldTurn: Int?
    /// Gives up on a “sentence” that has produced no words (noise the mic took for speech).
    private var wordsTask: Task<Void, Never>?
    /// A possible interruption; ASR must confirm words before playback is paused.
    private var candidatePhase: Phase?

    init() {
        audio.onSpeechStart = { [weak self] in self?.speechStarted() }
        audio.onAudio = { [weak self] data in self?.sendAudio(data) }
        audio.onSpeechEnd = { [weak self] in self?.speechEnded() }
        audio.onLevel = { [weak self] level in
            guard let meter = self?.voiceLevel, abs(meter.value - level) > 0.03 else { return }
            meter.value = level
        }
        audio.onCaptureLost = { [weak self] in self?.captureLost() }
    }

    /// The conversation is connected and can take a sentence.
    var canTalk: Bool {
        switch phase {
        case .connecting, .ended, .failed, .enrolling: return false
        default: return socket != nil
        }
    }

    // MARK: Voiceprint enrollment

    private func beginEnrollment() {
        enrollment = Enrollment()
        phase = .enrolling
        send(["type": "voiceprint.enroll.start"])
    }

    /// The child would rather not read now: this conversation hears everyone; the tablet asks again next time.
    func skipEnrollment() {
        guard phase == .enrolling else { return }
        send(["type": "voiceprint.enroll.cancel"])
        finishEnrollment(notice: "这次先不录。旁边有人说话，小熊也会听到。")
    }

    private func finishEnrollment(notice message: String?) {
        enrollment = nil
        wantsEnrollment = false
        audio.resetDetection()
        notice = message
        if phase == .enrolling { phase = .listening }
    }

    // MARK: Lifecycle

    func start(session: DeviceSession, child: RemoteChild) {
        stop()
        finished = false
        elements = []; focus = nil; caption = ""; heard = ""; notice = nil; photo = nil; looking = false
        enrollment = nil; wantsEnrollment = false
        phase = .connecting
        guard let base = try? APIClient.validate(session.server),
              var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else { phase = .failed("服务器地址不对，请让家长检查设置。"); return }
        components.scheme = base.scheme == "https" ? "wss" : "ws"
        components.path = (base.path.hasSuffix("/") ? String(base.path.dropLast()) : base.path) + "/v1/teacher"
        guard let url = components.url else { phase = .failed("服务器地址不对，请让家长检查设置。"); return }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(session.token)", forHTTPHeaderField: "Authorization")
        let task = URLSession.shared.webSocketTask(with: request)
        task.maximumMessageSize = 4_000_000
        socket = task
        task.resume()
        receiveTask = Task { [weak self] in await self?.receiveLoop(task) }
        // With a camera, the teacher may ask for a photo of what the child is working on.
        var start: [String: Any] = ["type": "session.start", "childId": child.id.uuidString.lowercased()]
        if CameraController.hasCamera { start["capabilities"] = ["photo"] }
        send(start)
    }

    func stop() {
        receiveTask?.cancel(); receiveTask = nil
        socket?.cancel(with: .normalClosure, reason: nil); socket = nil
        resetPresentation()
        audio.stop()
        phase = .ended
    }

    /// Typed input, or a suggestion the child tapped.
    func say(_ text: String) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, canTalk else { return }
        // The server drops a sentence it was still hearing when typed text arrives.
        if phase == .hearing { audio.resetDetection() }
        interruptIfNeeded()
        turn += 1
        heard = value
        photo = nil
        looking = false
        notice = nil
        phase = .thinking
        send(["type": "input.text", "text": String(value.prefix(1_000)), "turn": turn])
    }

    /// The child tapped the bear while it was talking or thinking: stop and listen.
    func interrupt() {
        guard phase == .speaking || phase == .thinking else { return }
        interruptIfNeeded()
        minTurn = turn + 1 // also drops the reply to a sentence that is still being recognized
        phase = .listening
    }

    /// The photo the teacher asked for (a JPEG): the teacher looks at it and answers.
    func sendPhoto(_ jpeg: Data, preview: UIImage) {
        guard phase == .camera, socket != nil else { return }
        resetPresentation()
        audio.resetDetection()
        turn += 1
        heard = "拍了一张照片"
        photo = preview
        looking = true
        notice = nil
        phase = .thinking
        send(["type": "input.image", "image": jpeg.base64EncodedString(), "turn": turn])
    }

    /// The child closed the camera without taking a photo.
    func cancelPhoto() {
        guard phase == .camera else { return }
        audio.resetDetection()
        notice = "不拍啦。想让小熊看的时候，再说“帮我拍一下”。"
        phase = .listening
    }

    // MARK: Mic events

    private func speechStarted() {
        if phase == .enrolling {
            guard enrollment != nil, enrollment?.checking == false, !enrollment!.sentences.isEmpty else { return }
            enrollment?.reading = true
            enrollment?.hint = nil
            return
        }
        // While the camera counts down the child is arranging the paper, not talking to the bear.
        guard voiceInput, canTalk, phase != .camera else { return }
        let prior = phase
        // VAD alone is not enough: coughs, doors and other speakers can cross its level threshold.
        candidatePhase = response >= 0 && (prior == .speaking || prior == .thinking) ? prior : nil
        if candidatePhase == nil { interruptIfNeeded() }
        heard = ""
        notice = nil
        phase = .hearing
        wordsTask?.cancel()
        wordsTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard let self, !Task.isCancelled, self.phase == .hearing,
                  self.heard.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            self.cancelHearing()
        }
    }

    private func sendAudio(_ data: Data) {
        guard voiceInput, phase == .hearing || (phase == .enrolling && enrollment?.reading == true) else { return }
        // The completion-handler send queues in call order, so audio and `input.audio.end` stay in sequence.
        socket?.send(.data(data)) { _ in }
    }

    private func speechEnded() {
        if phase == .enrolling {
            guard enrollment?.reading == true else { return }
            enrollment?.reading = false
            enrollment?.checking = true
            send(["type": "input.audio.end"])
            return
        }
        guard voiceInput, phase == .hearing else { return }
        wordsTask?.cancel(); wordsTask = nil
        turn += 1
        send(["type": "input.audio.end", "turn": turn])
        // Wait for the recognizer to return words or an empty result before pausing the teacher.
        if candidatePhase == nil { phase = .thinking }
    }

    /// Drops the sentence being heard (muted mid-sentence, or the mic went away).
    private func cancelHearing() {
        send(["type": "input.audio.cancel"])
        audio.resetDetection()
        let prior = candidatePhase
        candidatePhase = nil
        heard = ""
        phase = prior ?? .listening
        if prior == nil { resume() }
    }

    /// Pauses the reply while the child may be talking; `confirmInterrupt` or `resume` follows.
    private func hold() {
        heldTurn = turn
        playbackToken += 1 // completions of what was playing no longer count
        waitTask?.cancel(); waitTask = nil
        audio.stopPlayback()
        audio.strict = false
        outstanding = 0
        caption = ""
    }

    /// Words were heard: the held reply is cancelled, as a tap on the bear would.
    private func confirmInterrupt() {
        guard heldTurn != nil else { return }
        heldTurn = nil
        interruptIfNeeded()
    }

    /// Nothing was said after all: the bear repeats the segment it was on and goes on with the reply.
    private func resume() {
        guard heldTurn != nil else { return }
        heldTurn = nil
        guard let index = presenting, let segment = segments[index] else {
            phase = .thinking
            presentNextIfReady()
            return
        }
        audio.strict = true
        segments[index]?.played = false
        segments[index]?.waiting = false
        segments[index]?.waited = false
        segments[index]?.chunks.removeAll()
        phase = .speaking
        caption = segment.speech
        awaitingAnswer = segment.awaits
        for chunk in segment.all { schedule(chunk, segment: index) }
        finishIfPlayed()
    }

    private func captureLost() {
        if phase == .hearing { cancelHearing() }
        let wasEnrolling = phase == .enrolling
        if wasEnrolling { send(["type": "voiceprint.enroll.cancel"]); finishEnrollment(notice: nil) }
        voiceInput = false
        let lost = "麦克风断开了，可以先打字，或者退出再进来。"
        notice = wasEnrolling ? pendingEnrollmentNotice(after: lost) : lost
    }

    private func interruptIfNeeded() {
        // The server has usually generated the whole reply already; tell it how far the child actually got.
        if response >= 0 { send(["type": "response.cancel", "response": response, "played": started]) }
        resetPresentation()
        caption = ""
    }

    // MARK: Server events

    private func receiveLoop(_ task: URLSessionWebSocketTask) async {
        do {
            while !Task.isCancelled {
                let message = try await task.receive()
                // A message from a connection that was stopped or replaced: it belongs to an earlier conversation.
                guard !Task.isCancelled, socket === task else { return }
                switch message {
                case .string(let text): handle(text)
                case .data(let data): handleAudio(data)
                @unknown default: break
                }
            }
        } catch {
            guard !Task.isCancelled, socket === task else { return }
            socket = nil
            resetPresentation()
            audio.stop()
            phase = .failed("和小熊老师的连接断开了。")
        }
    }

    private func handle(_ raw: String) {
        guard let data = raw.data(using: .utf8),
              let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = event["type"] as? String else { return }
        let responseId = (event["response"] as? NSNumber)?.intValue
        let eventTurn = (event["turn"] as? NSNumber)?.intValue
        /// This event is about the latest sentence, and the child has not interrupted or started talking since.
        let wanted = (eventTurn == turn && turn >= minTurn && phase != .hearing)
            || (heldTurn != nil && eventTurn == heldTurn) // the reply on hold keeps arriving
        switch type {
        case "session.ready":
            let audioInfo = event["audio"] as? [String: Any]
            let output = audioInfo?["output"] as? [String: Any]
            voiceInput = audioInfo?["input"] is [String: Any]
            let voiceprint = event["voiceprint"] as? [String: Any]
            wantsEnrollment = voiceprint?["enabled"] as? Bool == true && voiceprint?["enrolled"] as? Bool != true
            let rate = (output?["sample_rate"] as? NSNumber)?.doubleValue ?? 24_000
            if let connection = socket { Task { await startAudio(outputRate: rate, for: connection) } }
        case "voiceprint.enroll.ready":
            guard phase == .enrolling else { return }
            enrollment?.sentences = event["sentences"] as? [String] ?? []
            // Nothing to read means nothing can be enrolled: talk now rather than wait on a sentence that never comes.
            if enrollment?.sentences.isEmpty != false {
                send(["type": "voiceprint.enroll.cancel"])
                finishEnrollment(notice: "这次没录好声音，先直接聊吧。下次进来再录。")
                return
            }
            enrollment?.needed = min(max((event["needed"] as? NSNumber)?.intValue ?? 3, 1), 10)
        case "voiceprint.enroll.sample":
            guard phase == .enrolling else { return }
            enrollment?.checking = false
            let needed = enrollment?.needed ?? 3
            enrollment?.count = min(max((event["count"] as? NSNumber)?.intValue ?? enrollment?.count ?? 0, 0), needed)
            if event["ok"] as? Bool == true {
                enrollment?.hint = (enrollment?.count ?? 0) < (enrollment?.needed ?? 3) ? "很好！读下一句。" : "读完啦，小熊在记…"
            } else {
                enrollment?.hint = event["reason"] as? String == "short" ? "没听完整，再读一遍这句吧。" : "没听清，再读一遍吧。"
            }
        case "voiceprint.enroll.failed":
            guard phase == .enrolling else { return }
            if event["reason"] as? String == "inconsistent" {
                enrollment?.checking = false
                enrollment?.count = 0
                enrollment?.hint = "要你自己读哦，旁边别人别说话。我们从第一句再来一遍。"
            } else {
                finishEnrollment(notice: nil)
            }
        case "voiceprint.enroll.done":
            // Only for the enrollment on screen: a late one after 先跳过 or a lost mic must not claim filtering is on.
            guard phase == .enrolling, enrollment != nil else { return }
            finishEnrollment(notice: "小熊记住你的声音啦！现在只听你说话。")
        case "input.rejected":
            // Another person's voice (voiceprint): dropped like noise; the bear carries on.
            guard phase == .hearing else { return }
            cancelHearing()
        case "input.transcript.partial":
            guard phase == .hearing, let text = event["text"] as? String else { return }
            if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if candidatePhase != nil { hold(); candidatePhase = nil }
                confirmInterrupt()
            }
            heard = text
        case "input.speech_end":
            // The recognizer heard the sentence end, often before the mic level drops (a noisy room, a quiet voice).
            guard phase == .hearing else { return }
            audio.resetDetection()
            speechEnded()
        case "input.transcript.final":
            if phase == .hearing, eventTurn == turn,
               let text = event["text"] as? String,
               !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if candidatePhase != nil { hold(); candidatePhase = nil }
                confirmInterrupt()
                heard = text
                phase = .thinking
                return
            }
            if heldTurn != nil, eventTurn == turn { confirmInterrupt() } // words, though no partial came first
            guard eventTurn == turn, turn >= minTurn, phase != .hearing else { return }
            heard = event["text"] as? String ?? heard
            phase = .thinking
        case "input.transcript.empty":
            guard eventTurn == turn else { return }
            if phase == .hearing, let prior = candidatePhase {
                candidatePhase = nil
                phase = prior
                return
            }
            guard phase == .thinking else { return }
            if heldTurn != nil { resume() } else { phase = .listening }
        case "response.start":
            guard let responseId else { return }
            guard wanted else { send(["type": "response.cancel", "response": responseId, "played": 0]); return }
            if heldTurn != nil { response = responseId; return } // keep the reply, but the child is still talking
            resetPresentation()
            looking = false
            response = responseId
            phase = .thinking
        case "segment":
            guard let responseId, responseId == response, let index = (event["index"] as? NSNumber)?.intValue else { return }
            segments[index] = Segment(speech: event["speech"] as? String ?? "", ops: event["board"] as? [[String: Any]] ?? [],
                                      awaits: event["await"] as? Bool ?? false, ends: event["end"] as? Bool ?? false,
                                      photo: event["photo"] as? Bool ?? false)
            presentNextIfReady()
        case "segment.audio.done":
            guard let responseId, responseId == response, let index = (event["index"] as? NSNumber)?.intValue, segments[index] != nil else { return }
            segments[index]?.audioDone = true
            segments[index]?.hasAudio = event["audio"] as? Bool ?? false
            if presenting == index { finishIfPlayed() }
        case "response.done":
            guard let responseId, responseId == response else { return }
            responseDone = true
            if presenting == nil { presentNextIfReady() }
        case "error":
            if let eventTurn, eventTurn != turn { return } // about a sentence the child has moved on from
            looking = false
            handleError(event["code"] as? String ?? "")
        default:
            break
        }
    }

    private func handleAudio(_ data: Data) {
        guard data.count > 4 else { return }
        let responseId = Int(data[data.startIndex]) << 8 | Int(data[data.startIndex + 1])
        let index = Int(data[data.startIndex + 2]) << 8 | Int(data[data.startIndex + 3])
        guard response >= 0, responseId == response & 0xffff, segments[index] != nil else { return }
        let pcm = data.subdata(in: (data.startIndex + 4)..<data.endIndex)
        segments[index]?.all.append(pcm)
        if presenting == index, heldTurn == nil { schedule(pcm, segment: index) } else { segments[index]?.chunks.append(pcm) }
    }

    private func handleError(_ code: String) {
        switch code {
        case "child_not_found", "session_not_started":
            fail("找不到这个孩子的资料，请让家长检查设置。")
        case "teacher_model_not_configured":
            fail("服务器还没有配置小熊老师的 AI 模型。")
        case "asr_not_configured":
            voiceInput = false
            audio.resetDetection()
            notice = "服务器还没有配置语音识别，可以先打字和小熊说话。"
            phase = .listening
        case "invalid_image":
            recoverable("照片没发出去，再说一次“帮我拍一下”吧。")
        case "rate_limited":
            recoverable("说得太快啦，休息一下再问。")
        case "asr_unavailable":
            recoverable("刚才没听清，再说一遍好吗？")
        case "voiceprint_unavailable":
            finishEnrollment(notice: nil)
        default:
            recoverable("小熊刚才走神了，再说一遍吧。")
        }
    }

    private func fail(_ message: String) {
        resetPresentation()
        audio.stop()
        phase = .failed(message)
    }

    /// Shows a hint and goes back to listening, unless the child is already saying the next sentence.
    private func recoverable(_ message: String) {
        notice = message
        guard phase != .hearing else { return }
        resetPresentation()
        phase = .listening
    }

    /// Starts the mic and speaker for the conversation on `connection`; does nothing once that conversation is over.
    private func startAudio(outputRate: Double, for connection: URLSessionWebSocketTask) async {
        let serverHears = voiceInput
        let allowed = voiceInput ? await AVAudioApplication.requestRecordPermission() : true
        // The page was closed, or a new conversation started, while the permission prompt was up.
        guard socket === connection else { return }
        if !allowed {
            voiceInput = false
            notice = "没有麦克风权限，可以先打字。家长可以在系统设置里打开。"
        }
        do {
            try audio.start(capture: voiceInput, outputRate: outputRate)
        } catch {
            if voiceInput {
                voiceInput = false
                notice = "麦克风启动失败，可以先打字和小熊说话。"
            }
            try? audio.start(capture: false, outputRate: outputRate)
        }
        audio.muted = muted
        guard phase == .connecting else { return }
        if wantsEnrollment, voiceInput { beginEnrollment(); return }
        if wantsEnrollment, serverHears { notice = pendingEnrollmentNotice(after: notice) }
        phase = .listening
    }

    /// The parent turned voiceprint on but the child cannot enroll now (no mic): say so, so it is not silently skipped.
    private func pendingEnrollmentNotice(after earlier: String?) -> String {
        let pending = "家长打开了“只听你的声音”，要先录一下声音。麦克风能用了以后，再进来一次就能录。"
        return [earlier, pending].compactMap { $0 }.joined(separator: "\n")
    }

    // MARK: Presentation

    private func presentNextIfReady() {
        guard presenting == nil, heldTurn == nil else { return }
        guard let segment = segments[nextIndex] else {
            if responseDone {
                response = -1
                audio.strict = false
                if phase == .speaking || phase == .thinking { phase = .listening }
            }
            return
        }
        let index = nextIndex
        presenting = index
        started = index + 1
        phase = .speaking
        audio.strict = true
        caption = segment.speech
        awaitingAnswer = segment.awaits
        if !segment.ops.isEmpty {
            withAnimation(.spring(duration: 0.45)) {
                for op in segment.ops {
                    if let id = BoardOps.apply(op, to: &elements) { focus = BoardFocus(id: id, tick: (focus?.tick ?? 0) + 1) }
                }
            }
        }
        segments[index]?.chunks.removeAll()
        for chunk in segment.chunks { schedule(chunk, segment: index) }
        finishIfPlayed()
    }

    private func schedule(_ pcm: Data, segment index: Int) {
        outstanding += 1
        let token = playbackToken
        let queued = audio.play(pcm) { [weak self] in
            guard let self, token == self.playbackToken else { return }
            self.outstanding -= 1
            self.finishIfPlayed()
        }
        if queued { segments[index]?.played = true }
    }

    private func finishIfPlayed() {
        guard heldTurn == nil, let index = presenting, let segment = segments[index], segment.audioDone, outstanding == 0 else { return }
        if !(segment.hasAudio && segment.played), !segment.waited {
            // Nothing was heard for this segment (no TTS, or the speaker is unavailable): leave it up long enough to read.
            guard !segment.waiting else { return }
            segments[index]?.waiting = true
            let seconds = max(1.5, Double(segment.speech.count) * 0.22)
            let token = playbackToken
            waitTask = Task { [weak self] in
                try? await Task.sleep(for: .seconds(seconds))
                guard let self, !Task.isCancelled, token == self.playbackToken else { return }
                self.segments[index]?.waited = true
                self.finishIfPlayed()
            }
            return
        }
        segments[index] = nil
        presenting = nil
        nextIndex = index + 1
        if segment.ends { // the goodbye has been heard: the conversation is over
            stop()
            finished = true
            return
        }
        if segment.photo { // the teacher asked to see the paper: nothing comes after this segment
            resetPresentation()
            audio.resetDetection()
            caption = segment.speech
            phase = .camera
            return
        }
        presentNextIfReady()
    }

    private func resetPresentation() {
        playbackToken += 1
        waitTask?.cancel(); waitTask = nil
        audio.stopPlayback()
        audio.strict = false
        response = -1
        segments.removeAll()
        presenting = nil
        nextIndex = 0
        outstanding = 0
        responseDone = false
        started = 0
        heldTurn = nil
        awaitingAnswer = false
    }

    private func send(_ object: [String: Any]) {
        guard let socket, let data = try? JSONSerialization.data(withJSONObject: object), let text = String(data: data, encoding: .utf8) else { return }
        socket.send(.string(text)) { _ in }
    }
}
