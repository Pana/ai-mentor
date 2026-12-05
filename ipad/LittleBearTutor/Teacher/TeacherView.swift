import SwiftUI
import UIKit

/// 小熊老师: a full-screen voice conversation with a whiteboard. The child just talks (no button to hold);
/// tapping the bear while it talks interrupts it, and the keyboard is there for when speech is not available.
struct TeacherView: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.dismiss) private var dismiss
    @StateObject private var teacher = TeacherSession()
    let child: RemoteChild
    @State private var typing = false
    @State private var draft = ""
    @FocusState private var fieldFocused: Bool

    private let suggestions = ["教我算 38 + 27", "今天有什么作业？", "怎么看钟表上的时间？", "为什么会有白天和黑夜？"]

    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width > geometry.size.height
            VStack(spacing: 0) {
                topBar
                Group {
                    if wide {
                        HStack(spacing: 24) {
                            board
                            panel(wide: true).frame(width: min(360, geometry.size.width * 0.3))
                        }
                    } else {
                        VStack(spacing: 20) {
                            board
                            panel(wide: false).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(.horizontal, 28).padding(.bottom, 20)
                if typing { inputBar }
            }
        }
        .feltBackground()
        .task { connect() }
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onChange(of: teacher.finished) { _, finished in
            guard finished else { return }
            // The child said goodbye: leave the last words up for a moment, then go back to the homework screen.
            Task { try? await Task.sleep(for: .seconds(1.2)); dismiss() }
        }
        .onDisappear {
            teacher.stop()
            UIApplication.shared.isIdleTimerDisabled = false
        }
    }

    private func connect() {
        guard let session = store.session else { return }
        teacher.start(session: session, child: child)
    }

    // MARK: Pieces

    private var topBar: some View {
        HStack(spacing: 16) {
            Button { dismiss() } label: {
                Label("结束", systemImage: "xmark").font(.system(size: 19, weight: .bold)).foregroundStyle(Color.ink)
                    .padding(.horizontal, 20).frame(height: 52).background(Color.card, in: Capsule()).overlay(Capsule().stroke(Color.line))
            }
            VStack(alignment: .leading, spacing: 2) {
                Text("小熊老师").font(.system(size: 26, weight: .heavy, design: .rounded)).foregroundStyle(Color.ink)
                Text("和\(child.name)一起学").font(.system(size: 15)).foregroundStyle(Color.ink3)
            }
            Spacer()
            if teacher.voiceInput {
                Button { teacher.muted.toggle() } label: {
                    Image(systemName: teacher.muted ? "mic.slash.fill" : "mic.fill").font(.system(size: 22, weight: .semibold))
                        .foregroundStyle(teacher.muted ? Color.redPen : Color.ink).frame(width: 52, height: 52)
                        .background(Color.card, in: Circle()).overlay(Circle().stroke(Color.line))
                }
                .accessibilityLabel(teacher.muted ? "打开麦克风" : "关闭麦克风")
            }
            Button { typing.toggle() } label: {
                Image(systemName: "keyboard").font(.system(size: 22, weight: .semibold)).foregroundStyle(typing ? Color.pine : Color.ink)
                    .frame(width: 52, height: 52).background(typing ? Color.pineSoft : Color.card, in: Circle()).overlay(Circle().stroke(Color.line))
            }
            .accessibilityLabel("打字")
        }
        .padding(.horizontal, 28).padding(.vertical, 14)
    }

    /// The whiteboard, or the camera while the teacher waits for the photo it asked for.
    @ViewBuilder private var board: some View {
        if teacher.phase == .camera {
            TeacherCameraPanel(onPhoto: { teacher.sendPhoto($0, preview: $1) }, onCancel: { teacher.cancelPhoto() })
                .transition(.opacity)
        } else if teacher.phase == .enrolling, let enrollment = teacher.enrollment {
            VoiceprintEnrollPanel(enrollment: enrollment, name: child.name, onSkip: { teacher.skipEnrollment() })
                .transition(.opacity)
        } else {
            WhiteboardView(elements: teacher.elements, focus: teacher.focus, placeholder: AnyView(emptyBoard))
        }
    }

    private var emptyBoard: some View {
        VStack(spacing: 22) {
            Text("想学什么，直接跟小熊说吧！").font(.system(size: 30, weight: .bold, design: .rounded)).foregroundStyle(Color.ink2)
            FlowRow(spacing: 12) {
                ForEach(suggestions, id: \.self) { text in
                    Button { teacher.say(text) } label: {
                        Text(text).font(.system(size: 20, weight: .semibold)).foregroundStyle(Color.pine)
                            .padding(.horizontal, 18).frame(height: 48).background(Color.pineSoft, in: Capsule())
                    }
                    .disabled(!teacher.canTalk)
                }
            }
            .frame(maxWidth: 560)
        }
        .padding(32)
    }

    /// The bear and what is being said: a column beside the board in landscape, a row under it in portrait.
    @ViewBuilder private func panel(wide: Bool) -> some View {
        if wide {
            VStack(spacing: 18) {
                Spacer(minLength: 0)
                orb(size: 200)
                status
                texts
                Spacer(minLength: 0)
            }
        } else {
            HStack(alignment: .center, spacing: 24) {
                VStack(spacing: 10) { orb(size: 140); status }
                VStack(spacing: 12) { texts }.frame(maxWidth: .infinity)
            }
        }
    }

    private func orb(size: CGFloat) -> some View {
        BearOrb(phase: teacher.phase, level: teacher.voiceLevel, size: size)
            .onTapGesture { teacher.interrupt() }
            .accessibilityAddTraits(.isButton)
            .accessibilityHint("小熊说话时点一下可以打断")
    }

    private var status: some View {
        Text(statusText).font(.system(size: 20, weight: .bold)).foregroundStyle(statusColor).multilineTextAlignment(.center)
    }

    @ViewBuilder private var texts: some View {
        if teacher.awaitingAnswer && teacher.phase == .listening {
            Chip(text: "轮到你说啦", fg: .honeyInk, bg: .honeySoft, size: 17)
        }
        if !teacher.caption.isEmpty {
            Text(teacher.caption).font(.system(size: 22, weight: .medium, design: .rounded)).foregroundStyle(Color.ink)
                .multilineTextAlignment(.center).lineLimit(5).minimumScaleFactor(0.7)
                .padding(16).frame(maxWidth: .infinity).felt(radius: 20)
                .animation(.easeInOut(duration: 0.2), value: teacher.caption)
        }
        if !teacher.heard.isEmpty {
            HStack(alignment: .top, spacing: 8) {
                Avatar(child: child, size: 30)
                Text(teacher.heard).font(.system(size: 18)).foregroundStyle(Color.ink2).lineLimit(3)
                if let photo = teacher.photo {
                    Spacer(minLength: 0)
                    Image(uiImage: photo).resizable().scaledToFit().frame(maxWidth: 96, maxHeight: 72)
                        .clipShape(RoundedRectangle(cornerRadius: 8)).accessibilityLabel("拍给小熊的照片")
                }
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Color.chip, in: RoundedRectangle(cornerRadius: 16))
        }
        if let notice = teacher.notice {
            Text(notice).font(.system(size: 16)).foregroundStyle(Color.honeyInk).multilineTextAlignment(.center)
        }
        if case .failed = teacher.phase {
            Button("再试一次", action: connect).buttonStyle(SecondaryButtonStyle())
        }
    }

    private var inputBar: some View {
        HStack(spacing: 12) {
            TextField("打字问小熊", text: $draft)
                .font(.system(size: 20)).padding(.horizontal, 20).frame(height: 56)
                .background(Color.card, in: Capsule()).overlay(Capsule().stroke(Color.line))
                .focused($fieldFocused)
                .submitLabel(.send)
                .onSubmit(sendDraft)
                .onAppear { fieldFocused = true }
            Button("发送", action: sendDraft).buttonStyle(PrimaryButtonStyle())
                .disabled(draft.trimmingCharacters(in: .whitespaces).isEmpty || !teacher.canTalk)
        }
        .padding(.horizontal, 28).padding(.vertical, 14)
        .feltBackground()
    }

    private func sendDraft() {
        guard teacher.canTalk else { return } // keep the text when the connection is down
        teacher.say(draft)
        draft = ""
    }

    private var statusText: String {
        switch teacher.phase {
        case .connecting: "正在叫小熊老师…"
        case .listening: teacher.muted ? "麦克风关着，可以打字" : (teacher.voiceInput ? "我在听，说吧" : "打字和小熊说话吧")
        case .hearing: "听着呢…"
        case .thinking: teacher.looking ? "小熊在看照片…" : "让我想一想…"
        case .speaking: "点我可以打断"
        case .ended: "下次见"
        case .camera: "放好就会自动拍"
        case .enrolling:
            if teacher.muted { "麦克风关着，打开才能录" }
            else if teacher.enrollment?.reading == true { "听着呢…" }
            else if teacher.enrollment?.checking == true { "小熊在听…" }
            else { "大声读出这句话" }
        case .failed(let message): message
        }
    }

    private var statusColor: Color {
        if case .failed = teacher.phase { return .redPen }
        return teacher.phase == .hearing || teacher.enrollment?.reading == true ? .pine : .ink2
    }
}

/// 让小熊记住你的声音: the child reads three sentences, one at a time, so the bear learns their voice (voiceprint).
/// Each sentence ends by itself when the child stops talking.
struct VoiceprintEnrollPanel: View {
    let enrollment: TeacherSession.Enrollment
    let name: String
    let onSkip: () -> Void

    var body: some View {
        VStack(spacing: 26) {
            Spacer(minLength: 0)
            Text("让小熊记住\(name)的声音").font(.system(size: 30, weight: .heavy, design: .rounded)).foregroundStyle(Color.ink)
            Text("记住以后，旁边有人说话，小熊也只听你的。").font(.system(size: 19)).foregroundStyle(Color.ink2)
            HStack(spacing: 12) {
                ForEach(0..<max(0, enrollment.needed), id: \.self) { index in
                    Circle().fill(index < enrollment.count ? Color.pine : Color.line).frame(width: 16, height: 16)
                }
            }
            .accessibilityElement().accessibilityLabel("读完 \(enrollment.count) 句，一共 \(enrollment.needed) 句")
            if enrollment.sentences.isEmpty {
                ProgressView()
            } else {
                VStack(spacing: 10) {
                    Text("第 \(min(enrollment.count + 1, enrollment.needed)) 句，大声读：").font(.system(size: 18, weight: .semibold)).foregroundStyle(Color.ink3)
                    Text(enrollment.sentence).font(.system(size: 38, weight: .bold, design: .rounded)).foregroundStyle(Color.ink)
                        .multilineTextAlignment(.center).minimumScaleFactor(0.6)
                        .padding(.horizontal, 28).padding(.vertical, 24).frame(maxWidth: 720).felt(radius: 24)
                        .overlay(RoundedRectangle(cornerRadius: 24).stroke(enrollment.reading ? Color.pine : .clear, lineWidth: 4))
                        .animation(.easeInOut(duration: 0.2), value: enrollment.reading)
                }
            }
            Text(enrollment.hint ?? " ").font(.system(size: 19, weight: .semibold)).foregroundStyle(Color.honeyInk)
            Spacer(minLength: 0)
            Button("先跳过", action: onSkip).buttonStyle(SecondaryButtonStyle())
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .felt(radius: 24)
    }
}

/// The bear in a ring that breathes while listening, follows the child's voice, spins while thinking
/// and pulses while talking.
struct BearOrb: View {
    let phase: TeacherSession.Phase
    @ObservedObject var level: VoiceLevel
    var size: CGFloat = 200
    @State private var pulse = false
    @State private var spin = false

    var body: some View {
        ZStack {
            Circle().fill(ringColor.opacity(0.14))
                .scaleEffect(scale)
                .animation(.easeOut(duration: 0.12), value: level.value)
            Circle().stroke(ringColor.opacity(0.5), lineWidth: 6)
                .scaleEffect(phase == .speaking && pulse ? 1.08 : 1)
            if phase == .thinking {
                Circle().trim(from: 0, to: 0.25).stroke(Color.honey, style: StrokeStyle(lineWidth: 6, lineCap: .round))
                    .rotationEffect(.degrees(spin ? 360 : 0))
                    .onAppear { withAnimation(.linear(duration: 1).repeatForever(autoreverses: false)) { spin = true } }
                    .onDisappear { spin = false }
            }
            BearView(size: size * 0.64)
        }
        .frame(width: size, height: size)
        .onAppear { withAnimation(.easeInOut(duration: 0.9).repeatForever()) { pulse = true } }
    }

    private var scale: CGFloat {
        switch phase {
        case .hearing, .enrolling: 0.9 + CGFloat(level.value) * 0.35
        case .listening: pulse ? 0.95 : 0.9
        case .speaking: pulse ? 1.05 : 0.95
        default: 0.9
        }
    }

    private var ringColor: Color {
        switch phase {
        case .hearing, .enrolling: .pine
        case .speaking: .honey
        case .failed: .redPen
        default: .ink3
        }
    }
}

/// The camera the teacher asked for. It counts down and takes the photo by itself, so a child who asked by voice only
/// has to put the paper under it; a tap takes it at once. Prefers the USB desk camera (its photo is cut down to the
/// page), then the back camera. The photo is sent to the teacher, never stored.
struct TeacherCameraPanel: View {
    let onPhoto: (Data, UIImage) -> Void
    let onCancel: () -> Void
    @StateObject private var camera = CameraController()
    @State private var remaining = 0
    @State private var countdown: Task<Void, Never>?
    @State private var shots = 0
    @State private var processing = false

    /// Long enough to slide the paper under a desk camera; a little longer to aim the iPad's own camera.
    private var seconds: Int { camera.isExternal ? 3 : 5 }

    var body: some View {
        ZStack {
            Color.black
            switch camera.status {
            case .denied:
                note("没有相机权限", "请家长在“设置 → 小熊伴学”中允许使用相机。现在可以把题念给小熊听。")
            case .unavailable:
                note("没有可用的摄像头", "可以把题念给小熊听。")
            case .failed:
                note("摄像头暂时用不了", "可以把题念给小熊听。")
            case .starting, .running:
                CameraPreview(camera: camera)
                    .contentShape(Rectangle())
                    .onTapGesture(perform: shoot)
                    .accessibilityElement()
                    .accessibilityLabel("摄像头画面，点一下马上拍")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { shoot() }
                    .modifier(ShutterFlash(shots: shots))
                if remaining > 0 {
                    Text("\(remaining)").font(.system(size: 132, weight: .heavy, design: .rounded)).foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.5), radius: 10).id(remaining)
                        .transition(.scale(scale: 1.6).combined(with: .opacity)).allowsHitTesting(false)
                }
            }
            VStack(spacing: 12) {
                HStack {
                    Label(camera.isExternal ? "外接摄像头" : "把要给小熊看的地方对准摄像头", systemImage: camera.isExternal ? "web.camera" : "camera.fill")
                        .font(.system(size: 17, weight: .bold)).foregroundStyle(.white)
                        .padding(.horizontal, 14).padding(.vertical, 8).background(.black.opacity(0.5), in: Capsule())
                    Spacer()
                    if camera.isExternal { ExternalCameraRotateButton(camera: camera) }
                }
                Spacer()
                HStack(spacing: 14) {
                    Button(action: cancel) {
                        Text("不拍了").font(.system(size: 20, weight: .bold)).foregroundStyle(.white)
                            .padding(.horizontal, 26).frame(height: 60).background(.black.opacity(0.5), in: Capsule())
                            .overlay(Capsule().stroke(.white.opacity(0.7), lineWidth: 2))
                    }
                    Button(action: shoot) {
                        Label(camera.capturing || processing ? "正在拍…" : "现在拍", systemImage: "camera.fill")
                            .font(.system(size: 20, weight: .bold)).foregroundStyle(Color.black)
                            .padding(.horizontal, 28).frame(height: 60).background(.white, in: Capsule())
                    }
                    .disabled(camera.status != .running || camera.capturing || processing)
                }
            }
            .padding(16)
        }
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .onAppear { camera.start() }
        .onDisappear { countdown?.cancel(); camera.stop() }
        .onChange(of: camera.status, initial: true) { _, status in
            if status == .running, countdown == nil { startCountdown() }
        }
    }

    private func startCountdown() {
        let total = seconds
        countdown = Task { @MainActor in
            for n in stride(from: total, through: 1, by: -1) {
                withAnimation(.spring(duration: 0.3)) { remaining = n }
                try? await Task.sleep(for: .seconds(1))
                if Task.isCancelled { return }
            }
            remaining = 0
            shoot()
        }
    }

    private func cancel() {
        countdown?.cancel()
        onCancel()
    }

    private func shoot() {
        guard camera.status == .running, !camera.capturing, !processing else { return }
        countdown?.cancel()
        remaining = 0
        shots += 1
        processing = true
        let external = camera.isExternal, deliver = onPhoto, giveUp = onCancel
        camera.capture { image in
            // Cropping and encoding take a moment on a 4K picture: off the main thread.
            DispatchQueue.global(qos: .userInitiated).async {
                let page = external ? ImageCropper.paper(image) : ImageCropper.upright(image)
                let rendered = PhotoStore.render(page, longSide: 2000)
                let jpeg = rendered.flatMap { PhotoStore.encode($0, from: 0.75, maxBytes: 2_500_000) }
                DispatchQueue.main.async {
                    processing = false
                    if let jpeg, let rendered { deliver(jpeg, rendered) } else { giveUp() }
                }
            }
        }
    }

    private func note(_ title: String, _ detail: String) -> some View {
        VStack(spacing: 10) {
            Image(systemName: "camera.fill").font(.largeTitle)
            Text(title).font(.title3.bold())
            Text(detail).multilineTextAlignment(.center)
        }
        .foregroundStyle(.white).padding(28)
    }
}
