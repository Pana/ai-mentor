import AVFoundation
import PencilKit


import SwiftUI
import UIKit

// MARK: - Grading: mark up each page, then grade and comment

enum MarkTool: String, CaseIterable, Identifiable {
    /// 拖动 marks nothing: one finger moves a zoomed page, or turns pages when not zoomed.
    case move, pen, check, circle
    var id: String { rawValue }
    var label: String { switch self { case .move: "拖动"; case .pen: "红笔"; case .check: "打勾"; case .circle: "圈出" } }
    var icon: String { switch self { case .move: "hand.point.up.left"; case .pen: "pencil.tip"; case .check: "checkmark"; case .circle: "circle" } }
    var stamps: Bool { self == .check || self == .circle }
    /// How the page reacts to fingers with this tool, shown under the tools.
    func hint(pages: Int) -> String {
        switch self {
        case .move: pages > 1 ? "单指拖动放大的页面，没放大时左右滑动翻页" : "单指拖动放大的页面，两指张开放大"
        case .pen: "单指画红笔，两指拖动和放大"
        case .check, .circle: "点一下\(label)，放大后单指拖动页面"
        }
    }
}

/// Red-pen drawings per page, with an undo history and PNG export at the photo's displayed frame.
@MainActor final class AnnotationModel: ObservableObject {
    @Published var drawings: [Int: PKDrawing] = [:]
    @Published private var history: [Int: [PKDrawing]] = [:]
    var sizes: [Int: CGSize] = [:]

    func set(_ drawing: PKDrawing, page: Int) {
        history[page, default: []].append(drawings[page] ?? PKDrawing())
        drawings[page] = drawing
    }
    /// Adds a ✓ or ○ in red pen at a point in the page's coordinates.
    func stamp(_ tool: MarkTool, at p: CGPoint, page: Int) {
        let points: [CGPoint]
        switch tool {
        case .check: points = [CGPoint(x: p.x - 16, y: p.y), CGPoint(x: p.x - 5, y: p.y + 13), CGPoint(x: p.x + 20, y: p.y - 18)]
        case .circle: points = (0...36).map { i in let a = Double(i) / 36 * 2 * .pi; return CGPoint(x: p.x + 34 * cos(a), y: p.y + 24 * sin(a)) }
        case .pen, .move: return
        }
        let strokePoints = points.enumerated().map { i, point in
            PKStrokePoint(location: point, timeOffset: Double(i) * 0.01, size: CGSize(width: 5, height: 5), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        var drawing = drawings[page] ?? PKDrawing()
        drawing.strokes.append(PKStroke(ink: AnnotationCanvas.ink.ink, path: PKStrokePath(controlPoints: strokePoints, creationDate: Date())))
        set(drawing, page: page)
    }
    func canUndo(_ page: Int) -> Bool { !(history[page]?.isEmpty ?? true) }
    func undo(_ page: Int) {
        guard let previous = history[page]?.popLast() else { return }
        drawings[page] = previous
    }
    var isEmpty: Bool { drawings.values.allSatisfy { $0.strokes.isEmpty } }

    /// One transparent PNG per page (so overlays line up with pages by index), or none when nothing was marked.
    func overlays(pages: Int) -> [Data] {
        guard !isEmpty else { return [] }
        return (0..<pages).map { page in
            let size = sizes[page] ?? CGSize(width: 300, height: 400)
            let image = (drawings[page] ?? PKDrawing()).image(from: CGRect(origin: .zero, size: size), scale: 2)
            return image.pngData() ?? Data()
        }
    }
}

/// The canvas with the page photo inside it, so pinching zooms the photo and the red pen together.
/// The drawing stays in unzoomed page points; `contentSize` and the photo follow the zoom, as PencilKit expects.
final class PageCanvasView: PKCanvasView {
    let imageView = UIImageView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        imageView.contentMode = .scaleToFill
        insertSubview(imageView, at: 0)
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        fit()
    }

    func fit() {
        let size = CGSize(width: bounds.width * zoomScale, height: bounds.height * zoomScale)
        if contentSize != size { contentSize = size }
        if imageView.frame != CGRect(origin: .zero, size: size) { imageView.frame = CGRect(origin: .zero, size: size) }
        // PencilKit adds its own views lazily; the photo must stay under the ink.
        if subviews.first !== imageView { sendSubviewToBack(imageView) }
    }
}

struct AnnotationCanvas: UIViewRepresentable {
    @ObservedObject var model: AnnotationModel
    let page: Int
    let tool: MarkTool
    let image: UIImage
    @Binding var zoomed: Bool
    let resetToken: Int

    static let ink = PKInkingTool(.pen, color: UIColor(red: 0.82, green: 0.24, blue: 0.17, alpha: 1), width: 5)
    static let maxZoom: CGFloat = 5

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> PageCanvasView {
        let canvas = PageCanvasView()
        canvas.drawingPolicy = .anyInput
        canvas.tool = Self.ink
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.minimumZoomScale = 1
        canvas.maximumZoomScale = Self.maxZoom
        canvas.showsHorizontalScrollIndicator = false
        canvas.showsVerticalScrollIndicator = false
        canvas.delegate = context.coordinator
        canvas.imageView.image = image
        // Stamps go through UIKit so they land in the canvas's zoomed coordinates and don't block pinching.
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
        canvas.addGestureRecognizer(tap)
        context.coordinator.tap = tap
        return canvas
    }

    func updateUIView(_ canvas: PageCanvasView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        canvas.drawingGestureRecognizer.isEnabled = tool == .pen
        coordinator.tap?.isEnabled = tool.stamps
        // With the pen one finger draws, so moving a zoomed page takes two; with 拖动 or a stamp tool one finger moves it.
        canvas.panGestureRecognizer.minimumNumberOfTouches = tool == .pen ? 2 : 1
        if canvas.imageView.image !== image { canvas.imageView.image = image }
        if coordinator.resetToken != resetToken {
            coordinator.resetToken = resetToken
            canvas.setZoomScale(1, animated: true)
        }
        let drawing = model.drawings[page] ?? PKDrawing()
        if canvas.drawing != drawing {
            coordinator.applying = true
            canvas.drawing = drawing
            coordinator.applying = false
        }
    }

    @MainActor final class Coordinator: NSObject, PKCanvasViewDelegate {
        var parent: AnnotationCanvas
        var applying = false
        var resetToken = 0
        weak var tap: UITapGestureRecognizer?
        init(_ parent: AnnotationCanvas) {
            self.parent = parent
            resetToken = parent.resetToken
        }

        func canvasViewDrawingDidChange(_ canvas: PKCanvasView) {
            guard !applying, canvas.drawing != parent.model.drawings[parent.page] else { return }
            parent.model.set(canvas.drawing, page: parent.page)
        }

        @objc func tapped(_ recognizer: UITapGestureRecognizer) {
            guard let canvas = recognizer.view as? PKCanvasView else { return }
            let p = recognizer.location(in: canvas)   // zoomed content coordinates
            let zoom = canvas.zoomScale
            parent.model.stamp(parent.tool, at: CGPoint(x: p.x / zoom, y: p.y / zoom), page: parent.page)
        }

        func scrollViewDidZoom(_ scrollView: UIScrollView) {
            (scrollView as? PageCanvasView)?.fit()
            let zoomed = scrollView.zoomScale > 1.01
            if zoomed != parent.zoomed { Task { @MainActor in self.parent.zoomed = zoomed } }
        }
    }
}

/// One submitted page sized to the photo, with the drawing layer exactly on top of it. Two fingers zoom in.
struct AnnotatePage: View {
    @EnvironmentObject private var store: HomeworkStore
    let fileId: UUID
    let page: Int
    @ObservedObject var model: AnnotationModel
    let tool: MarkTool
    @Binding var zoomed: Bool
    @State private var image: UIImage?
    @State private var resetToken = 0

    var body: some View {
        Group {
            if let image {
                Color.clear.aspectRatio(image.size, contentMode: .fit)
                    .overlay(GeometryReader { geo in
                        AnnotationCanvas(model: model, page: page, tool: tool, image: image, zoomed: $zoomed, resetToken: resetToken)
                            .onAppear { model.sizes[page] = geo.size }
                            .onChange(of: geo.size) { _, size in model.sizes[page] = size }
                    })
                    // The photo view inside the canvas isn't reachable by accessibility, so the page as a whole is the image.
                    .accessibilityElement(children: .ignore)
                    .accessibilityAddTraits(.isImage)
                    .accessibilityLabel("第 \(page + 1) 页，在这一页上\(tool.label)")
                    .accessibilityIdentifier("review-page")
                    .overlay(alignment: .topTrailing) {
                        if zoomed {
                            Button("还原大小") { resetToken += 1 }
                                .font(.subheadline).foregroundStyle(.white)
                                .padding(.horizontal, 14).padding(.vertical, 8)
                                .background(Color.black.opacity(0.6), in: Capsule())
                                .padding(8)
                        }
                    }
            } else { ProgressView().tint(.white) }
        }
        .task { if let data = try? await store.fileData(fileId) { image = UIImage(data: data) } }
    }
}

struct ReviewFlow: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.dismiss) private var dismiss
    let item: RemoteHomework
    let submission: Submission
    @StateObject private var marks = AnnotationModel()
    @State private var page = 0
    @State private var scrolledPage: Int? = 0
    @State private var zoomedPages: Set<Int> = []
    @State private var tool = MarkTool.pen
    @State private var grading = false

    private var pageCount: Int { submission.fileIds.count }
    /// Swiping turns pages only when it can't mean anything else: not with the pen (it draws) and not on a zoomed page (it moves the page).
    private var canSwipePages: Bool { pageCount > 1 && tool != .pen && !zoomedPages.contains(page) }

    var body: some View {
        NavigationStack {
            Group {
                if item.isOffline && !grading { annotate } else { GradeForm(item: item, submission: submission, marks: marks, onDone: { dismiss() }) }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if grading && item.isOffline { Button("批注") { grading = false } } else { Button("取消") { dismiss() } }
                }
                if item.isOffline && !grading && pageCount > 1 {
                    ToolbarItemGroup(placement: .primaryAction) {
                        Button { turn(to: page - 1) } label: { Image(systemName: "chevron.left") }.disabled(page == 0).accessibilityLabel("上一页")
                        Button { turn(to: page + 1) } label: { Image(systemName: "chevron.right") }.disabled(page >= pageCount - 1).accessibilityLabel("下一页")
                    }
                }
            }
        }
    }

    private var annotate: some View {
        VStack(spacing: 0) {
            // A paging scroll view rather than a page TabView, so swiping can be switched off while the fingers mark or move the page.
            GeometryReader { geo in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 0) {
                        ForEach(Array(submission.fileIds.enumerated()), id: \.offset) { index, file in
                            AnnotatePage(fileId: file, page: index, model: marks, tool: tool, zoomed: zoomBinding(index))
                                .padding(12)
                                .frame(width: geo.size.width, height: geo.size.height)
                                .id(index)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollTargetBehavior(.paging)
                .scrollPosition(id: $scrolledPage)
                .scrollDisabled(!canSwipePages)
            }
            .onChange(of: scrolledPage) { _, value in if let value { page = value } }
            VStack(spacing: 12) {
                HStack {
                    ForEach(MarkTool.allCases) { t in
                        Button { tool = t } label: {
                            VStack(spacing: 2) { Image(systemName: t.icon).font(.title3); Text(t.label).font(.caption2) }
                                .frame(width: 60, height: 52).background(tool == t ? Color.white.opacity(0.18) : .clear, in: RoundedRectangle(cornerRadius: 12))
                                .foregroundStyle(tool == t ? Color(hex: 0xE5584A) : Color(hex: 0xD9D2C5))
                        }
                        .accessibilityLabel(t.label)
                        .accessibilityIdentifier("tool-\(t.rawValue)")
                        .accessibilityAddTraits(tool == t ? .isSelected : [])
                    }
                    Button { marks.undo(page) } label: {
                        VStack(spacing: 2) { Image(systemName: "arrow.uturn.backward").font(.title3); Text("撤销").font(.caption2) }.frame(width: 60, height: 52).foregroundStyle(Color(hex: 0xD9D2C5))
                    }
                    .accessibilityIdentifier("tool-undo")
                    .disabled(!marks.canUndo(page))
                }
                Text(tool.hint(pages: pageCount)).font(.caption).foregroundStyle(Color(hex: 0xD9D2C5))
                Button("下一步：打分") { grading = true }.buttonStyle(PrimaryButtonStyle(height: 50)).frame(maxWidth: .infinity)
            }
            .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 8).background(Color(hex: 0x26241F))
        }
        .background(Color(hex: 0x1B1A18).ignoresSafeArea())
        .toolbarBackground(Color(hex: 0x1B1A18), for: .navigationBar)
        .toolbarColorScheme(.dark, for: .navigationBar)
        .navigationTitle("\(SubjectStyle.label(item.subject)) · 第 \(page + 1) / \(submission.fileIds.count) 页")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func zoomBinding(_ index: Int) -> Binding<Bool> {
        Binding(get: { zoomedPages.contains(index) }, set: { if $0 { zoomedPages.insert(index) } else { zoomedPages.remove(index) } })
    }

    private func turn(to index: Int) {
        guard (0..<pageCount).contains(index) else { return }
        withAnimation { scrolledPage = index }
    }
}

struct GradeForm: View {
    @EnvironmentObject private var store: HomeworkStore
    let item: RemoteHomework
    let submission: Submission
    @ObservedObject var marks: AnnotationModel
    let onDone: () -> Void
    @State private var grade = "EXCELLENT"
    @State private var requireCorrection = false
    @State private var comment = ""
    @State private var saving = false
    private let phrases = ["字很工整", "比昨天进步了", "再细心一点", "订正好就是优"]

    var body: some View {
        Form {
            Section {
                HStack {
                    SubjectTag(subject: item.subject, size: 13)
                    Text(item.content).lineLimit(2)
                }
                if !item.isRoutine { Text(submission.onTime ? "按时交（\(store.rules.finishTime) 前）" : "晚于 \(store.rules.finishTime) 交").font(.footnote).foregroundStyle(submission.onTime ? Color.pine : Color(hex: 0xA04A06)) }
                if item.isRecording, let audio = submission.fileIds.first { AudioPlayerButton(fileId: audio) }
                if item.isVideo, let video = submission.fileIds.first {
                    RemoteVideoPlayer(fileId: video).frame(height: 240).clipShape(RoundedRectangle(cornerRadius: 12))
                }
                if item.isOffline { Text(marks.isEmpty ? "没有批注" : "已批注").font(.footnote).foregroundStyle(Color.ink3) }
            }
            Section("评分") {
                HStack(spacing: 8) {
                    ForEach(GradeStyle.all, id: \.self) { g in
                        Button { grade = g } label: {
                            Text(GradeStyle.label(g)).font(.system(size: g == "TRY_AGAIN" ? 15 : 20, weight: .bold))
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .background(grade == g ? Color.pineSoft : Color.card, in: RoundedRectangle(cornerRadius: 14))
                                .overlay(RoundedRectangle(cornerRadius: 14).stroke(grade == g ? Color.pine : Color.line, lineWidth: grade == g ? 2 : 1))
                                .foregroundStyle(grade == g ? Color.pine : Color.ink)
                        }
                        .buttonStyle(.plain).accessibilityAddTraits(grade == g ? .isSelected : [])
                    }
                }
                Toggle("要求订正后再交", isOn: $requireCorrection)
            }
            Section("评语") {
                TextField("写给孩子的话", text: $comment, axis: .vertical).lineLimit(2...5)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack { ForEach(phrases, id: \.self) { p in Button(p) { comment = comment.isEmpty ? p : comment + "，" + p }.buttonStyle(.bordered).font(.footnote) } }
                }
            }
            Section {
                if !item.isRoutine && submission.onTime && submission.attempt == 1 { HStack { Text("按时交"); Spacer(); Text("+\(store.rules.onTime) 分钟").bold() } }
                HStack { Text("评分 \(GradeStyle.label(grade))"); Spacer(); Text("+\(gradeTopUp) 分钟").bold() }
                if requireCorrection { Text("订正后评分提高，会补上差额。").font(.footnote).foregroundStyle(Color.ink2) }
            } header: { Text("这次的奖励") }
            .listRowBackground(Color.honeySoft)
            Section {
                Button { save() } label: { HStack { Text(saving ? "正在发送…" : "完成批改，发给\(store.child(item.childId)?.name ?? "孩子")").bold(); if saving { ProgressView() } } }
                    .disabled(saving)
            }
        }
        .feltList()
        .navigationTitle("打分与评语")
        .navigationBarTitleDisplayMode(.inline)
        .keyboardDoneButton()
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("发送") { save() }.disabled(saving) } }
    }

    /// Grade points minus what earlier grades on this homework already paid.
    private var gradeTopUp: Int {
        let earlier = item.submissions.compactMap { $0.review?.grade }.map { store.rules.points(for: $0) }.max() ?? 0
        return max(0, store.rules.points(for: grade) - earlier)
    }

    private func save() {
        saving = true
        Task {
            await perform(store) {
                try await store.review(submission, of: item, grade: grade, comment: comment, requireCorrection: requireCorrection,
                                       overlays: marks.overlays(pages: submission.fileIds.count))
                onDone()
            }
            saving = false
        }
    }
}

// MARK: - Audio playback (recorded reading / recitation)

@MainActor final class AudioPlayback: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published var playing = false
    private var player: AVAudioPlayer?
    func stop() { player?.stop(); playing = false }
    func toggle(_ data: Data) {
        if playing { stop(); return }
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        player = try? AVAudioPlayer(data: data)
        player?.delegate = self
        playing = player?.play() ?? false
    }
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.playing = false }
    }
}

struct AudioPlayerButton: View {
    @EnvironmentObject private var store: HomeworkStore
    let fileId: UUID
    @StateObject private var playback = AudioPlayback()
    @State private var data: Data?
    var body: some View {
        Button {
            if let data { playback.toggle(data) }
        } label: {
            Label(data == nil ? "正在加载录音…" : (playback.playing ? "停止" : "播放录音"), systemImage: playback.playing ? "stop.fill" : "play.fill")
        }
        .buttonStyle(.bordered).disabled(data == nil)
        .task { data = try? await store.fileData(fileId) }
    }
}
