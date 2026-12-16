import PhotosUI
import SwiftUI
import UIKit

/// Parent app (iPhone): 作业 · 录入 · 每天坚持 · 奖励.
struct ParentApp: View {
    enum Tab: Hashable { case homework, entry, routines, rewards }
    @State private var tab = Tab.homework
    @AppStorage("parent.childId") private var childIdText = ""

    var body: some View {
        VStack(spacing: 0) {
            TeacherAlertBanner()
            LockAlertBanner { tab = .rewards }
            tabs
        }
    }

    private var tabs: some View {
        TabView(selection: $tab) {
            ParentOverview(childIdText: $childIdText)
                .tabItem { Label("作业", systemImage: "list.bullet") }.tag(Tab.homework)
            ParentEntry(onSaved: { tab = .homework })
                .tabItem { Label("录入", systemImage: "plus.circle") }.tag(Tab.entry)
            ParentRoutines(childIdText: $childIdText)
                .tabItem { Label("每天坚持", systemImage: "arrow.clockwise") }.tag(Tab.routines)
            ParentRewards(childIdText: $childIdText)
                .tabItem { Label("奖励", systemImage: "play.rectangle") }.tag(Tab.rewards)
        }
        .tint(.pine)
    }
}

/// Child switcher for parent pages; falls back to the first child.
struct ChildSwitcher: View {
    @EnvironmentObject private var store: HomeworkStore
    @Binding var childIdText: String
    var body: some View {
        if store.children.count > 1 {
            Picker("孩子", selection: Binding(get: { selected(store, childIdText)?.id ?? UUID() }, set: { childIdText = $0.uuidString })) {
                ForEach(store.children) { Text($0.name).tag($0.id) }
            }
            .pickerStyle(.segmented).frame(maxWidth: 200)
        }
    }
}

@MainActor func selected(_ store: HomeworkStore, _ text: String) -> RemoteChild? {
    store.child(UUID(uuidString: text)) ?? store.children.first
}

// MARK: - 作业: completion by date

struct ParentOverview: View {
    @EnvironmentObject private var store: HomeworkStore
    @Binding var childIdText: String
    @State private var showingSettings = false
    @State private var showingTeacher = false
    @State private var path: [UUID] = []

    var body: some View {
        NavigationStack(path: $path) {
            let child = selected(store, childIdText)
            List {
                if store.children.isEmpty {
                    Section {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("先添加孩子").font(.headline)
                            Text("在设置里添加孩子，再用配对码连接孩子的 iPad。").foregroundStyle(Color.ink2)
                            Button("打开设置") { showingSettings = true }.buttonStyle(.borderedProminent)
                        }.padding(.vertical, 6)
                    }
                }
                if let child {
                    let waiting = store.items(child: child.id).filter(\.awaitingReview)
                    if let first = waiting.last {
                        Section {
                            Button { path.append(first.id) } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("\(waiting.count) 项作业等你批改").font(.headline)
                                        Text("\(SubjectStyle.label(first.subject)) · \(first.content)").font(.subheadline).lineLimit(1).opacity(0.85)
                                    }
                                    Spacer()
                                    Text("去批改").bold()
                                    Image(systemName: "chevron.right")
                                }.foregroundStyle(.white)
                            }
                            .listRowBackground(Color.pine)
                        }
                    }
                    let groups = store.grouped(child: child.id) { $0.date >= Day.add(store.today, -30) }
                    if groups.isEmpty { Section { Text("还没有作业。到“录入”里粘贴老师发的作业。").foregroundStyle(Color.ink2) } }
                    ForEach(groups, id: \.day) { group in
                        Section {
                            ForEach(group.items) { item in
                                NavigationLink(value: item.id) { ParentRow(item: item) }
                            }
                        } header: {
                            HStack {
                                Text(Day.label(group.day, today: store.today))
                                Spacer()
                                let regular = group.items.filter { !$0.isRoutine }
                                if !regular.isEmpty { Text("交了 \(regular.filter { !$0.needsWork }.count) / \(regular.count)") }
                            }
                        }
                    }
                }
                Section { SyncFootnote() }.listRowBackground(Color.clear)
            }
            .refreshable { await store.sync() }
            .feltList()
            .navigationTitle("作业")
            .navigationDestination(for: UUID.self) { ParentHomeworkDetail(id: $0) }
            .toolbar {
                ToolbarItem(placement: .principal) { ChildSwitcher(childIdText: $childIdText) }
                ToolbarItem(placement: .topBarLeading) {
                    if child != nil { Button { showingTeacher = true } label: { Image(systemName: "graduationcap") }.accessibilityLabel("小熊老师：错题本和记忆") }
                }
                ToolbarItem(placement: .topBarTrailing) { Button { showingSettings = true } label: { Image(systemName: "gearshape") }.accessibilityLabel("设置") }
            }
            .sheet(isPresented: $showingSettings) { ParentSettings() }
            .sheet(isPresented: $showingTeacher) { if let child { ParentTeacherReport(child: child) } }
        }
    }
}

struct ParentRow: View {
    @EnvironmentObject private var store: HomeworkStore
    let item: RemoteHomework
    var body: some View {
        HStack(spacing: 10) {
            SubjectTag(subject: item.subject, size: 13)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.content).font(.body).lineLimit(2)
                if item.isRoutine { Text("每天坚持").font(.caption).foregroundStyle(Color.honeyInk) }
                else if let due = item.dueDate, due != item.date { Text("\(Day.short(due)) 交").font(.caption).foregroundStyle(Color.ink3) }
            }
            Spacer()
            switch item.status {
            case "SUBMITTED": Chip(text: "待批改", fg: Color(hex: 0x34557A), bg: Color(hex: 0xE8EEF6), size: 13)
            case "NEEDS_CORRECTION": Chip(text: "订正中", fg: Color(hex: 0xA04A06), bg: Color(hex: 0xFDEBDC), size: 13)
            case "REVIEWED":
                if let grade = item.latestReview?.grade { GradeBadge(grade: grade, size: 28) } else { Chip(text: "已打卡", fg: .pine, bg: .pineSoft, size: 13) }
            default: Text("未开始").font(.footnote).foregroundStyle(Color.ink3)
            }
        }
    }
}

// MARK: - Homework detail (parent)

struct ParentHomeworkDetail: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.dismiss) private var dismiss
    let id: UUID
    @State private var reviewing: Submission?
    @State private var editing = false
    @State private var confirmingDelete = false

    var body: some View {
        if let item = store.homework[id] {
            List {
                Section {
                    HStack { SubjectTag(subject: item.subject, size: 13); Chip(text: modeLabel(item), size: 13); Spacer() }
                    Text(item.content).font(.title3)
                    LabeledContent("布置日期", value: Day.label(item.date, today: store.today))
                    if let due = item.dueDate { LabeledContent("老师要求", value: "\(Day.label(due, today: store.today)) 交") }
                    if !item.parentTodo.isEmpty { Label(item.parentTodo, systemImage: "person.fill.checkmark").foregroundStyle(Color.honeyInk) }
                    if !item.rawText.isEmpty {
                        DisclosureGroup("老师原话") { Text(item.rawText).font(.footnote).foregroundStyle(Color.ink2).textSelection(.enabled) }
                    }
                }
                if !item.attachmentIds.isEmpty {
                    Section("附带图片") {
                        ScrollView(.horizontal) {
                            HStack { ForEach(item.attachmentIds, id: \.self) { RemoteImage(fileId: $0, contentMode: .fill, preview: true).frame(width: 90, height: 90).clipShape(RoundedRectangle(cornerRadius: 10)) } }
                        }
                    }
                }
                ForEach(item.submissions.reversed()) { submission in
                    Section(submission.attempt == 1 ? "提交" : "第 \(submission.attempt) 次提交（订正）") {
                        SubmissionSummary(item: item, submission: submission)
                        if submission.id == item.latest?.id, item.awaitingReview {
                            Button("开始批改") { reviewing = submission }.buttonStyle(.borderedProminent).frame(maxWidth: .infinity)
                        }
                    }
                }
                if item.submissions.isEmpty { Section { Text("孩子还没有提交。").foregroundStyle(Color.ink2) } }
                Section {
                    Button("修改作业") { editing = true }
                    // Anchored to the button: iOS shows the confirmation as a popover pointing at the view it is attached to.
                    Button("删除作业", role: .destructive) { confirmingDelete = true }
                        .confirmationDialog("删除这项作业？", isPresented: $confirmingDelete, titleVisibility: .visible) {
                            Button("删除", role: .destructive) { Task { await perform(store) { try await store.delete(id); dismiss() } } }
                            Button("取消", role: .cancel) {}
                        } message: { Text("会同时删除孩子提交的照片、录音、录像和批改，奖励记录保留。") }
                }
            }
            .feltList()
            .navigationTitle(SubjectStyle.label(item.subject))
            .navigationBarTitleDisplayMode(.inline)
            .fullScreenCover(item: $reviewing) { submission in ReviewFlow(item: item, submission: submission) }
            .sheet(isPresented: $editing) { EditHomeworkView(item: item) }
        } else {
            ContentUnavailableView("作业已删除", systemImage: "trash")
        }
    }
}

struct SubmissionSummary: View {
    @EnvironmentObject private var store: HomeworkStore
    let item: RemoteHomework
    let submission: Submission
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(submitTime(submission)).font(.subheadline)
                if !item.isRoutine { Chip(text: submission.onTime ? "按时" : "晚交", fg: submission.onTime ? .pine : Color(hex: 0xA04A06), bg: submission.onTime ? .pineSoft : Color(hex: 0xFDEBDC), size: 12) }
            }
            if let seconds = submission.durationSeconds { Text("\(item.isVideo ? "录像" : "计时") \(seconds / 60) 分 \(seconds % 60) 秒").foregroundStyle(Color.ink2) }
            if item.isRecording, let audio = submission.fileIds.first { AudioPlayerButton(fileId: audio) }
            if item.isVideo, let video = submission.fileIds.first { RemoteVideoPlayer(fileId: video).frame(height: 220).clipShape(RoundedRectangle(cornerRadius: 10)) }
            if item.isOffline { SubmissionPages(submission: submission) }
            if let review = submission.review {
                HStack(alignment: .top, spacing: 10) {
                    GradeBadge(grade: review.grade, size: 34)
                    VStack(alignment: .leading, spacing: 4) {
                        if !review.comment.isEmpty { Text(review.comment) }
                        if review.requireCorrection { Text("要求订正后再交").font(.footnote).foregroundStyle(Color(hex: 0xA04A06)) }
                    }
                }
            }
        }
    }
}

/// The handed-in pages, big enough to read: one page fills the row; with several, each takes most of it and the next one peeks in.
struct SubmissionPages: View {
    let submission: Submission
    private static let maxWidth: CGFloat = 480

    var body: some View {
        if submission.fileIds.count == 1 {
            page(0).frame(maxWidth: Self.maxWidth).frame(maxWidth: .infinity)
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(submission.fileIds.indices, id: \.self) { index in
                        page(index).containerRelativeFrame(.horizontal) { width, _ in min(width * 0.85, Self.maxWidth) }
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.viewAligned)
        }
    }

    private func page(_ index: Int) -> some View {
        AnnotatedPage(photo: submission.fileIds[index], overlay: overlayFile(submission, index), preview: true)
            .aspectRatio(3 / 4, contentMode: .fit)
            .background(Color.chip).clipShape(RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .ignore).accessibilityAddTraits(.isImage)
            .accessibilityLabel("第 \(index + 1) 页")
    }
}

func overlayFile(_ submission: Submission, _ index: Int) -> UUID? {
    guard let ids = submission.review?.annotationFileIds, ids.count == submission.fileIds.count else { return nil }
    return ids[index]
}

func submitTime(_ submission: Submission) -> String {
    guard let date = ISO8601DateFormatter.fractional.date(from: submission.submittedAt) ?? ISO8601DateFormatter().date(from: submission.submittedAt) else { return "已提交" }
    return "\(date.formatted(.dateTime.month().day().hour().minute())) 交"
}

extension ISO8601DateFormatter {
    static let fractional: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
}

struct EditHomeworkView: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.dismiss) private var dismiss
    let item: RemoteHomework
    @State private var draft = DraftItem()
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form { DraftFields(draft: $draft, sharedCount: 0) }
                .feltList()
                .navigationTitle("修改作业")
                .keyboardDoneButton()
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存") {
                            saving = true
                            Task {
                                await perform(store) {
                                    try await store.update(item.id, content: draft.content, subject: draft.subject, date: draft.date, dueDate: draft.hasDue ? draft.dueDate : nil,
                                                           mode: draft.kind.mode, onlineKind: draft.kind.onlineKind, durationMinutes: draft.kind.usesDuration ? draft.minutes : nil, parentTodo: draft.parentTodo)
                                    dismiss()
                                }
                                saving = false
                            }
                        }.disabled(saving || draft.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                .onAppear { draft = DraftItem(item) }
        }
    }
}

// MARK: - 录入: paste the teacher's message → AI clean-up → check → save

/// How a homework item gets done.
enum DoneBy: String, CaseIterable, Identifiable {
    case photo, timer, recording, video
    var id: String { rawValue }
    var label: String { switch self { case .photo: "本子上写，拍照交"; case .timer: "在 iPad 上计时"; case .recording: "在 iPad 上录音"; case .video: "在 iPad 上录像" } }
    var mode: String { self == .photo ? "OFFLINE" : "ONLINE" }
    var onlineKind: String? { switch self { case .photo: nil; case .timer: "TIMER"; case .recording: "RECORDING"; case .video: "VIDEO" } }
    var usesDuration: Bool { self == .timer }
    init(mode: String, onlineKind: String?) {
        if mode == "OFFLINE" { self = .photo; return }
        switch onlineKind { case "TIMER": self = .timer; case "VIDEO": self = .video; default: self = .recording }
    }
    /// Default for an AI-parsed item: the kind the AI suggested for online work, otherwise a recording as before.
    init(parsedMode mode: String, onlineKind: String?) {
        self = mode == "OFFLINE" ? .photo : DoneBy(mode: mode, onlineKind: onlineKind ?? "RECORDING")
    }
}

struct DraftItem: Identifiable {
    var id = UUID()
    var subject = "MATH"
    var content = ""
    var date = ""
    var hasDue = false
    var dueDate = ""
    var kind = DoneBy.photo
    var minutes = 10
    var parentTodo = ""
    /// Whether the 作业单 pictures from AI 整理 go with this item.
    var attachImages = false
    /// Pictures that belong to this item alone, picked in its own section.
    var photos: [HomeworkPhoto] = []

    static let maxOwnPhotos = 6
    /// The server's limit on pictures per homework.
    static let maxAttachments = 9

    /// How many more pictures this item can take: 6 of its own, and never past the server's 9 with the shared ones.
    func photoRoom(sharedCount: Int) -> Int {
        min(Self.maxOwnPhotos, Self.maxAttachments - (attachImages ? sharedCount : 0)) - photos.count
    }

    init() {}
    init(_ parsed: ParsedItem, date: String, attachImages: Bool) {
        subject = parsed.subject; content = parsed.content; self.date = date
        hasDue = parsed.dueDate != nil; dueDate = parsed.dueDate ?? Day.add(date, 1)
        kind = DoneBy(parsedMode: parsed.mode, onlineKind: parsed.onlineKind)
        parentTodo = parsed.parentTodo; self.attachImages = attachImages
    }
    init(_ item: RemoteHomework) {
        subject = item.subject; content = item.content; date = item.date
        hasDue = item.dueDate != nil; dueDate = item.dueDate ?? Day.add(item.date, 1)
        kind = DoneBy(mode: item.mode, onlineKind: item.onlineKind); minutes = item.durationMinutes ?? 10; parentTodo = item.parentTodo
    }
}

/// Day strings ↔ DatePicker.
func dayBinding(_ text: Binding<String>) -> Binding<Date> {
    Binding(get: { Day.date(text.wrappedValue) ?? Date() },
            set: { text.wrappedValue = Day.string($0, TimeZone(identifier: "UTC")!) })
}

/// One item's fields. [sharedCount] is how many 作业单 pictures (from AI 整理) the item may switch on; [ownPhotos] lets the item
/// pick its own pictures (new items only: editing a saved item leaves its pictures alone).
struct DraftFields: View {
    @Binding var draft: DraftItem
    let sharedCount: Int
    var ownPhotos = false
    var body: some View {
        Picker("科目", selection: $draft.subject) { ForEach(SubjectStyle.all, id: \.self) { Text(SubjectStyle.label($0)).tag($0) } }
        TextField("作业内容", text: $draft.content, axis: .vertical).lineLimit(2...8)
        Picker("怎么完成", selection: $draft.kind) { ForEach(DoneBy.allCases) { Text($0.label).tag($0) } }
        if draft.kind.usesDuration { Stepper("时长 \(draft.minutes) 分钟", value: $draft.minutes, in: 1...120) }
        DatePicker("布置日期", selection: dayBinding($draft.date), displayedComponents: .date).environment(\.timeZone, TimeZone(identifier: "UTC")!)
        Toggle("老师要求的交作业日期", isOn: $draft.hasDue)
        if draft.hasDue { DatePicker("交作业日期", selection: dayBinding($draft.dueDate), in: (Day.date(draft.date) ?? Date())..., displayedComponents: .date).environment(\.timeZone, TimeZone(identifier: "UTC")!) }
        TextField("家长要做的事（例如签字）", text: $draft.parentTodo)
        if sharedCount > 0 {
            Toggle("附上作业单的 \(sharedCount) 张图片", isOn: $draft.attachImages)
                .disabled(!draft.attachImages && draft.photos.count + sharedCount > DraftItem.maxAttachments)
        }
        if ownPhotos {
            PhotoPickerRows(photos: $draft.photos, room: draft.photoRoom(sharedCount: sharedCount),
                            caption: sharedCount > 0 ? "这一项自己的图片（选填）" : "图片（选填）：作业单、课本页，最多 \(DraftItem.maxOwnPhotos) 张",
                            libraryTitle: "从相册选", cameraTitle: "拍照")
        }
    }
}

/// Picked pictures with remove buttons, then 从相册选 and 拍照 rows; at most [room] more can be added.
struct PhotoPickerRows: View {
    @Binding var photos: [HomeworkPhoto]
    let room: Int
    var caption: String?
    let libraryTitle: String
    let cameraTitle: String
    @State private var pickerItems: [PhotosPickerItem] = []

    var body: some View {
        if let caption { Text(caption).font(.footnote).foregroundStyle(Color.ink2) }
        if !photos.isEmpty {
            ScrollView(.horizontal) {
                HStack {
                    ForEach(Array(photos.enumerated()), id: \.offset) { index, photo in
                        ZStack(alignment: .topTrailing) {
                            if let image = UIImage(data: photo.thumbnail ?? photo.jpeg) { Image(uiImage: image).resizable().scaledToFill().frame(width: 76, height: 76).clipShape(RoundedRectangle(cornerRadius: 10)) }
                            Button { photos.remove(at: index) } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.white, .black.opacity(0.6)) }
                                .buttonStyle(.borderless).accessibilityLabel("删除图片")
                        }
                    }
                }
            }
        }
        PhotosPicker(selection: $pickerItems, maxSelectionCount: max(room, 1), matching: .images) { Label(libraryTitle, systemImage: "photo.on.rectangle") }
            .disabled(room <= 0)
            .task(id: pickerItems) {
                guard !pickerItems.isEmpty else { return }
                let limit = room
                var added = 0
                for item in pickerItems where added < limit {
                    guard let data = try? await item.loadTransferable(type: Data.self), !Task.isCancelled else { continue }
                    if append(data) { added += 1 }
                }
                pickerItems = []
            }
        if CameraController.hasCamera {
            PhotoSourceButtons(cameraTitle: cameraTitle, showsLibrary: false) { append($0) }.disabled(room <= 0)
        }
    }

    @discardableResult private func append(_ data: Data) -> Bool {
        guard room > 0, let image = UIImage(data: data), let photo = PhotoStore.homeworkPhoto(image) else { return false }
        photos.append(photo)
        return true
    }
}

/// How the parent enters homework: AI splits the teacher's message, or the parent fills items in directly.
enum EntryMode: String, CaseIterable, Identifiable {
    case ai, manual
    var id: Self { self }
    var label: String { self == .ai ? "AI 整理" : "手动填写" }
    var hint: String {
        self == .ai ? "粘贴老师发的作业，AI 拆成一项项，你核对后保存。" : "自己一项项填写，填完直接保存。"
    }
}

struct ParentEntry: View {
    @EnvironmentObject private var store: HomeworkStore
    let onSaved: () -> Void
    @AppStorage("parent.entryMode") private var mode = EntryMode.ai
    @State private var text = ""
    @State private var images: [HomeworkPhoto] = []
    @State private var childIds: Set<UUID> = []
    @State private var drafts: [DraftItem] = []
    @State private var manualDrafts: [DraftItem] = []
    @State private var showingResult = false
    @State private var aiMessage = ""
    @State private var busy = false
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("录入方式", selection: $mode) { ForEach(EntryMode.allCases) { Text($0.label).tag($0) } }
                        .pickerStyle(.segmented)
                        .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                } footer: { Text(mode.hint) }
                Section {
                    if store.children.isEmpty { Text("先在“作业 → 设置”里添加孩子。").foregroundStyle(Color.ink2) }
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack {
                            Text("给").foregroundStyle(Color.ink2)
                            ForEach(store.children) { child in
                                let on = childIds.contains(child.id)
                                Button(child.name) { if on { childIds.remove(child.id) } else { childIds.insert(child.id) } }
                                    .buttonStyle(.bordered).tint(on ? .pine : .gray).fontWeight(on ? .bold : .regular)
                                    .accessibilityAddTraits(on ? .isSelected : [])
                            }
                        }
                    }
                }
                switch mode {
                case .ai:
                    Section {
                        TextEditor(text: $text).frame(minHeight: 180).font(.body)
                        Button { if let s = UIPasteboard.general.string { text = s } } label: { Label("从剪贴板粘贴", systemImage: "doc.on.clipboard") }
                    } header: { Text("老师发的作业") } footer: { Text("直接从班级群复制过来就行，口语和表情 AI 会整理掉。") }
                    imagesSection
                    Section {
                        Button { parse() } label: { HStack { Text(busy ? "AI 正在整理…" : "让 AI 整理").bold(); if busy { ProgressView() } } }
                            .disabled(busy || childIds.isEmpty || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                case .manual:
                    // Filling in by hand, each item picks its own pictures; the 作业单 above is for AI 整理, which then lets each item switch it on.
                    DraftList(drafts: $manualDrafts, sharedCount: 0)
                    Section {
                        Button { saveManual() } label: { HStack { Text(saving ? "正在保存…" : "加入\(childNames(store, childIds))的作业（\(manualDrafts.count) 项）").bold(); if saving { ProgressView() } } }
                            .disabled(!canSaveManual)
                    } footer: { Text("加入后，孩子的 iPad 下次同步就能看到。") }
                }
            }
            .feltList()
            .navigationTitle("录入作业")
            .keyboardDoneButton()
            .toolbar {
                if mode == .manual {
                    ToolbarItem(placement: .confirmationAction) { Button("保存") { saveManual() }.disabled(!canSaveManual) }
                }
            }
            .navigationDestination(isPresented: $showingResult) {
                // The form keeps its rows until the next entry replaces them, so nothing it binds to disappears mid-dismissal.
                EntryResult(drafts: $drafts, images: images, message: aiMessage, childIds: childIds, rawText: text) {
                    showingResult = false; text = ""; images = []; onSaved()
                }
            }
            .onAppear {
                if childIds.isEmpty, let first = store.children.first { childIds = [first.id] }
                if manualDrafts.isEmpty { manualDrafts = [blank()] }
            }
        }
    }

    private var imagesSection: some View {
        Section {
            PhotoPickerRows(photos: $images, room: 6 - images.count, libraryTitle: "从相册选图片", cameraTitle: "拍作业单")
        } header: { Text("图片（选填）") } footer: { Text("作业单、课本页。最多 6 张。整理后可以选附到哪几项。") }
    }

    private var canSaveManual: Bool { !saving && !childIds.isEmpty && !manualDrafts.isEmpty && draftsComplete(manualDrafts) }

    private func parse() {
        busy = true
        Task {
            await perform(store) {
                let result = try await store.parse(text: text)
                aiMessage = result.message
                let parsed = result.items.enumerated().map { DraftItem($1, date: store.today, attachImages: $0 == 0 && !images.isEmpty) }
                drafts = parsed.isEmpty ? [blank()] : parsed
                showingResult = true
            }
            busy = false
        }
    }

    private func saveManual() {
        saving = true
        Task {
            await perform(store) {
                try await saveDrafts(manualDrafts, images: [], childIds: childIds, rawText: "", store: store)
                manualDrafts = [blank()]; onSaved()
            }
            saving = false
        }
    }

    private func blank() -> DraftItem { blankDraft(today: store.today) }
}

func blankDraft(today: String) -> DraftItem { var d = DraftItem(); d.date = today; d.dueDate = Day.add(today, 1); return d }
func draftsComplete(_ drafts: [DraftItem]) -> Bool { !drafts.contains { $0.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } }
@MainActor func childNames(_ store: HomeworkStore, _ ids: Set<UUID>) -> String { store.children.filter { ids.contains($0.id) }.map(\.name).joined(separator: "、") }

/// Saves each draft for every selected child, uploading each picture once however many children get it.
@MainActor func saveDrafts(_ drafts: [DraftItem], images: [HomeworkPhoto], childIds: Set<UUID>, rawText: String, store: HomeworkStore) async throws {
    let attachments = !images.isEmpty && drafts.contains(where: \.attachImages) ? try await store.uploadImages(images) : []
    var own: [UUID: [UUID]] = [:]
    for d in drafts where !d.photos.isEmpty { own[d.id] = try await store.uploadImages(d.photos) }
    try await store.create(newHomework(drafts, children: store.children, childIds: childIds, rawText: rawText, attachments: attachments, own: own))
}

/// One new homework per draft for every selected child. The shared 作业单 pictures go only with the drafts that switch them on;
/// [own] holds each draft's own uploaded pictures by draft id.
func newHomework(_ drafts: [DraftItem], children: [RemoteChild], childIds: Set<UUID>, rawText: String, attachments: [UUID], own: [UUID: [UUID]] = [:]) -> [NewHomework] {
    children.filter { childIds.contains($0.id) }.flatMap { child in
        drafts.map { d in
            NewHomework(childId: child.id, subject: d.subject, date: d.date, dueDate: d.hasDue ? max(d.dueDate, d.date) : nil,
                        content: d.content.trimmingCharacters(in: .whitespacesAndNewlines), rawText: String(rawText.prefix(5000)),
                        mode: d.kind.mode, onlineKind: d.kind.onlineKind, durationMinutes: d.kind.usesDuration ? d.minutes : nil,
                        parentTodo: d.parentTodo, attachmentIds: (d.attachImages ? attachments : []) + (own[d.id] ?? []))
        }
    }
}

/// One section per draft plus “再加一项”; shared by the AI result page ([sharedCount] 作业单 pictures) and manual entry (none).
struct DraftList: View {
    @EnvironmentObject private var store: HomeworkStore
    @Binding var drafts: [DraftItem]
    let sharedCount: Int
    var body: some View {
        ForEach($drafts) { $draft in
            Section {
                DraftFields(draft: $draft, sharedCount: sharedCount, ownPhotos: true)
                if drafts.count > 1 { Button("删除这一项", role: .destructive) { drafts.removeAll { $0.id == draft.id } } }
            } header: { Text(SubjectStyle.label(draft.subject)) }
        }
        Section { Button { drafts.append(blankDraft(today: store.today)) } label: { Label("再加一项", systemImage: "plus") } }
    }
}

struct EntryResult: View {
    @EnvironmentObject private var store: HomeworkStore
    @Binding var drafts: [DraftItem]
    let images: [HomeworkPhoto]
    let message: String
    let childIds: Set<UUID>
    let rawText: String
    let onSaved: () -> Void
    @State private var saving = false

    var body: some View {
        Form {
            if !message.isEmpty { Section { Label(message, systemImage: "sparkles").foregroundStyle(Color.ink2) } }
            DraftList(drafts: $drafts, sharedCount: images.count)
            Section {
                Button { save() } label: { HStack { Text(saving ? "正在保存…" : "加入\(childNames(store, childIds))的作业（\(drafts.count) 项）").bold(); if saving { ProgressView() } } }
                    .disabled(saving || !draftsComplete(drafts))
            } footer: { Text("加入后，孩子的 iPad 下次同步就能看到。") }
        }
        .feltList()
        .navigationTitle("核对作业")
        .navigationBarTitleDisplayMode(.inline)
        .keyboardDoneButton()
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("保存") { save() }.disabled(saving || !draftsComplete(drafts))
            }
        }
    }

    private func save() {
        saving = true
        Task {
            await perform(store) {
                try await saveDrafts(drafts, images: images, childIds: childIds, rawText: rawText, store: store)
                onSaved()
            }
            saving = false
        }
    }
}

// MARK: - 每天坚持

struct ParentRoutines: View {
    @EnvironmentObject private var store: HomeworkStore
    @Binding var childIdText: String
    @State private var editing: RoutineDraft?
    @State private var warnFourth = false

    var body: some View {
        NavigationStack {
            let child = selected(store, childIdText)
            let mine = store.routines.filter { $0.childId == child?.id }
            let active = mine.filter(\.active).count
            List {
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack { Text("启用 \(active) 项").font(.headline); Spacer(); Text("建议 3 项，最多 5 项").font(.footnote).foregroundStyle(Color.ink3) }
                        HStack(spacing: 4) { ForEach(0..<5) { i in Capsule().fill(i < active ? Color.pine : Color(hex: 0xF0E2C4)).frame(height: 8) } }
                    }.padding(.vertical, 4)
                }
                Section {
                    ForEach(mine) { routine in
                        Button { editing = RoutineDraft(routine) } label: {
                            HStack {
                                SubjectTag(subject: routine.subject, size: 13)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(routine.title).font(.headline).foregroundStyle(routine.active ? Color.ink : Color.ink3)
                                    Text(RoutineDraft(routine).summary).font(.footnote).foregroundStyle(Color.ink2)
                                }
                                Spacer()
                                if !routine.active { Text("已暂停").font(.footnote).foregroundStyle(Color.ink3) }
                            }
                        }
                    }
                    if let child {
                        Button {
                            var draft = RoutineDraft(); draft.childId = child.id
                            if active >= 3 { warnFourth = true; pendingDraft = draft } else { editing = draft }
                        } label: { Label("添加一项", systemImage: "plus") }
                        .disabled(active >= 5)
                    }
                } footer: { Text(active >= 5 ? "已满 5 项。先暂停或删除一项再加。" : "每天坚持会按设定的日子自动出现在孩子的“今天”里。") }
            }
            .feltList()
            .navigationTitle("每天坚持")
            .toolbar { ToolbarItem(placement: .principal) { ChildSwitcher(childIdText: $childIdText) } }
            .sheet(item: $editing) { RoutineEditor(draft: $0) }
            .alert("项目有点多了", isPresented: $warnFourth) {
                Button("仍然添加") { editing = pendingDraft }
                Button("取消", role: .cancel) {}
            } message: { Text("每天坚持太多，孩子容易坚持不下来。建议保持 3 项以内。") }
        }
    }
    @State private var pendingDraft: RoutineDraft?
}

struct RoutineDraft: Identifiable {
    var id = UUID()
    var isNew = true
    var childId = UUID()
    var title = ""
    var subject = "ENGLISH"
    var kind = DoneBy.timer
    var minutes = 5
    var weekdays: Set<Int> = Set(0...6)
    var active = true
    var sortOrder = 0

    init() {}
    init(_ r: Routine) {
        id = r.id; isNew = false; childId = r.childId; title = r.title; subject = r.subject
        kind = DoneBy(mode: r.mode, onlineKind: r.onlineKind); minutes = r.durationMinutes ?? 5
        weekdays = Set(r.weekdays); active = r.active; sortOrder = r.sortOrder
    }
    var summary: String {
        let days = weekdays == Set(0...6) ? "每天" : weekdays == Set(1...5) ? "周一到周五" : "每周" + weekdays.sorted().map { Day.weekdayNames[$0] }.joined(separator: "、")
        return "\(days) · \(kind == .timer ? "iPad 计时 \(minutes) 分钟" : kind.label)"
    }
    var input: RoutineInput {
        RoutineInput(childId: childId, title: title.trimmingCharacters(in: .whitespacesAndNewlines), subject: subject, mode: kind.mode, onlineKind: kind.onlineKind,
                     durationMinutes: kind.usesDuration ? minutes : nil, quantity: nil, weekdays: weekdays.sorted(), active: active, sortOrder: sortOrder)
    }
}

struct RoutineEditor: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.dismiss) private var dismiss
    @State var draft: RoutineDraft
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("名称，例如：英语朗读 5 分钟", text: $draft.title)
                    Picker("科目", selection: $draft.subject) { ForEach(SubjectStyle.all, id: \.self) { Text(SubjectStyle.label($0)).tag($0) } }
                    Picker("怎么完成", selection: $draft.kind) { ForEach(DoneBy.allCases) { Text($0.label).tag($0) } }
                    if draft.kind.usesDuration { Stepper("时长 \(draft.minutes) 分钟", value: $draft.minutes, in: 1...120) }
                }
                Section("哪些天") {
                    HStack {
                        Button("每天") { draft.weekdays = Set(0...6) }.buttonStyle(.bordered)
                        Button("周一到周五") { draft.weekdays = Set(1...5) }.buttonStyle(.bordered)
                    }
                    HStack {
                        ForEach([1, 2, 3, 4, 5, 6, 0], id: \.self) { day in
                            let on = draft.weekdays.contains(day)
                            Button(Day.weekdayNames[day]) { if on { draft.weekdays.remove(day) } else { draft.weekdays.insert(day) } }
                                .frame(maxWidth: .infinity).padding(.vertical, 8)
                                .background(on ? Color.pine : Color.chip, in: Circle()).foregroundStyle(on ? .white : Color.ink)
                                .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                }
                Section { Toggle("启用", isOn: $draft.active) }
                if !draft.isNew {
                    Section { Button("删除", role: .destructive) { Task { await perform(store) { try await store.deleteRoutine(draft.id); dismiss() } } } }
                }
            }
            .feltList()
            .navigationTitle(draft.isNew ? "添加每天坚持" : "修改每天坚持")
            .keyboardDoneButton()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        saving = true
                        Task { await perform(store) { try await store.saveRoutine(id: draft.id, draft.input); dismiss() }; saving = false }
                    }.disabled(saving || draft.title.trimmingCharacters(in: .whitespaces).isEmpty || draft.weekdays.isEmpty)
                }
            }
        }
    }
}

// MARK: - 奖励

struct ParentRewards: View {
    @EnvironmentObject private var store: HomeworkStore
    @Binding var childIdText: String
    @State private var rules = RewardRules()
    @State private var saving = false
    @State private var adjusting: AdjustDraft?

    var body: some View {
        NavigationStack {
            let child = selected(store, childIdText)
            Form {
                if let child, let summary = store.rewards[child.id] {
                    Section {
                        HStack {
                            stat("今天攒了", "\(summary.earnedToday) 分钟", .honey)
                            stat("今天用了", "\(summary.usedToday) 分钟", .white)
                            stat("余额", "\(summary.balance) 分钟", .white)
                        }
                        .listRowBackground(Color.ink)
                    }
                }
                if let child {
                    Section {
                        HStack(spacing: 12) {
                            Button { adjusting = AdjustDraft(child: child, takeAway: true) } label: {
                                Label("扣时间", systemImage: "minus.circle.fill").bold().frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.borderedProminent).tint(Color.redPen)
                            Button { adjusting = AdjustDraft(child: child, takeAway: false) } label: {
                                Label("加时间", systemImage: "plus.circle.fill").bold().frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.borderedProminent).tint(Color.pine)
                        }
                    } footer: { Text("手动扣或加的时间会记在明细里，孩子能看到原因。") }
                }
                LockStatusSection()
                Section("怎么攒") {
                    Stepper("按时交（\(rules.finishTime) 前）+\(rules.onTime)", value: $rules.onTime, in: 0...60)
                    DatePicker("每天完成时间", selection: clockBinding($rules.finishTime), displayedComponents: .hourAndMinute)
                    Stepper("评分 优 +\(rules.gradeExcellent)", value: $rules.gradeExcellent, in: 0...60)
                    Stepper("评分 良 +\(rules.gradeGood)", value: $rules.gradeGood, in: 0...60)
                    Stepper("评分 中 +\(rules.gradeFair)", value: $rules.gradeFair, in: 0...60)
                    Stepper("每天坚持打卡一项 +\(rules.checkin)", value: $rules.checkin, in: 0...60)
                    Stepper("连续打卡 7 天 +\(rules.streak7)", value: $rules.streak7, in: 0...120)
                    Text("订正后评分提高，会补上差额。").font(.footnote).foregroundStyle(Color.ink3)
                }
                Section("怎么用") {
                    Toggle("当天作业全交了才能用", isOn: $rules.requireAllSubmitted)
                    Stepper("每天最多用 \(rules.dailyCap) 分钟", value: $rules.dailyCap, in: 0...240, step: 5)
                    DatePicker("可以用的开始时间", selection: clockBinding($rules.windowStart), displayedComponents: .hourAndMinute)
                    DatePicker("结束时间", selection: clockBinding($rules.windowEnd), displayedComponents: .hourAndMinute)
                }
                Section {
                    Button { save() } label: { HStack { Text(saving ? "正在保存…" : "保存规则").bold(); if saving { ProgressView() } } }
                        .disabled(saving || rules == store.rules)
                } footer: {
                    Text("锁定和解锁动画、游戏 App 需要在孩子的 iPad 上授权“屏幕使用时间”，要等加入付费的 Apple 开发者计划后才能开启。现在奖励时间会照常记账和计时。")
                }
                if let child, let summary = store.rewards[child.id], !summary.entries.isEmpty {
                    Section("最近明细") {
                        ForEach(summary.entries.prefix(20)) { entry in
                            HStack { Text(rewardReason(entry, store: store)); Spacer(); Text(entry.minutes > 0 ? "+\(entry.minutes)" : "\(entry.minutes)").bold().foregroundStyle(entry.minutes > 0 ? Color.honeyInk : Color.ink2) }
                        }
                    }
                }
            }
            .feltList()
            .navigationTitle("奖励")
            .toolbar { ToolbarItem(placement: .principal) { ChildSwitcher(childIdText: $childIdText) } }
            .onAppear { rules = store.rules }
            .onChange(of: store.rules) { _, new in if !saving { rules = new } }
            .sheet(item: $adjusting) { AdjustRewardSheet(draft: $0) }
        }
    }

    private func stat(_ title: String, _ value: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(title).font(.caption).foregroundStyle(Color(hex: 0xD9D2C5)); Text(value).font(.headline).foregroundStyle(color) }
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func save() {
        saving = true
        Task { await perform(store) { try await store.saveRules(rules) }; saving = false }
    }
}

struct AdjustDraft: Identifiable {
    let id = UUID()
    let child: RemoteChild
    let takeAway: Bool
}

/// A parent takes away (or adds) reward time by hand, with a reason the child sees.
struct AdjustRewardSheet: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.dismiss) private var dismiss
    let draft: AdjustDraft
    @State private var minutes = 10
    @State private var note = ""
    @State private var countsAsUsed = false
    @State private var saving = false
    /// One id for the whole sheet: tapping 确定 again after a network error can't take the time away twice.
    @State private var requestId = UUID()

    private var verb: String { draft.takeAway ? "扣" : "加" }
    private static let penaltyReasons = ["超时玩", "作业拖拉", "不守约定"], usedReasons = ["看电视", "玩手机", "在外面玩"]
    private var reasons: [String] { draft.takeAway ? (countsAsUsed ? Self.usedReasons : Self.penaltyReasons) : ["做家务", "表现好", "主动学习"] }

    var body: some View {
        let summary = store.rewards[draft.child.id]
        let balance = summary?.balance ?? 0
        let after = balance + (draft.takeAway ? -minutes : minutes)
        let usedToday = summary?.usedToday ?? 0
        NavigationStack {
            Form {
                if draft.takeAway {
                    Section {
                        Picker("扣的是", selection: $countsAsUsed) {
                            Text("惩罚扣除").tag(false)
                            Text("已经用掉了").tag(true)
                        }
                        .pickerStyle(.segmented)
                    } footer: {
                        Text(countsAsUsed
                             ? "孩子已经在别处用掉了这些时间（比如看电视、玩手机）。会算进“今天用了”，占每天最多能用的时间。"
                             : "作为惩罚扣掉，不算“今天用了”，不影响孩子今天还能用多少。")
                    }
                }
                Section {
                    Stepper("\(verb) \(minutes) 分钟", value: $minutes, in: 5...240, step: 5)
                    HStack {
                        ForEach([5, 10, 15, 30], id: \.self) { m in
                            Button("\(m)") { minutes = m }
                                .frame(maxWidth: .infinity).padding(.vertical, 8)
                                .background(minutes == m ? Color.ink : Color.chip, in: Capsule()).foregroundStyle(minutes == m ? .white : Color.ink)
                                .buttonStyle(.plain).accessibilityAddTraits(minutes == m ? .isSelected : [])
                        }
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(after < 0 ? "余额会变成 \(after) 分钟，之后攒到的时间先补上欠的。" : "\(draft.child.name)的余额：\(balance) → \(after) 分钟")
                        if draft.takeAway && countsAsUsed {
                            Text("今天用了：\(usedToday) → \(usedToday + minutes) 分钟（每天最多 \(store.rules.dailyCap) 分钟）")
                        }
                    }
                }
                Section {
                    TextField("原因（孩子能看到，可以不填）", text: $note)
                    HStack {
                        ForEach(reasons, id: \.self) { r in
                            Button(r) { note = r }.buttonStyle(.bordered).tint(Color.ink)
                        }
                    }
                }
            }
            .feltList()
            .navigationTitle("给\(draft.child.name)\(verb)时间")
            .navigationBarTitleDisplayMode(.inline)
            // A quick reason picked for the other kind no longer fits.
            .onChange(of: countsAsUsed) { _, used in if (used ? Self.penaltyReasons : Self.usedReasons).contains(note) { note = "" } }
            .keyboardDoneButton()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("确定\(verb)") {
                        saving = true
                        Task {
                            await perform(store) {
                                try await store.adjustReward(id: requestId, child: draft.child.id, minutes: draft.takeAway ? -minutes : minutes,
                                                             note: String(note.prefix(50)), countsAsUsed: draft.takeAway && countsAsUsed)
                                dismiss()
                            }
                            saving = false
                        }
                    }.bold().disabled(saving)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// "HH:mm" strings ↔ DatePicker.
func clockBinding(_ text: Binding<String>) -> Binding<Date> {
    Binding(get: {
        let parts = text.wrappedValue.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 19, minute: parts.last ?? 0, second: 0, of: Date()) ?? Date()
    }, set: {
        let c = Calendar.current.dateComponents([.hour, .minute], from: $0)
        text.wrappedValue = String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    })
}

@MainActor func rewardReason(_ entry: RewardEntry, store: HomeworkStore) -> String {
    let homeworkId = UUID(uuidString: String(entry.refId.prefix(36)))
    let name = homeworkId.flatMap { store.homework[$0] }.map { "\(SubjectStyle.label($0.subject)) · \($0.content.prefix(12))" }
    switch entry.reason {
    case "ON_TIME": return "\(name ?? "作业") · 按时交"
    case "GRADE": return "\(name ?? "作业") · 评分"
    case "CHECKIN": return "\(name ?? "每天坚持") · 打卡"
    case "STREAK7": return "连续打卡 7 天"
    case "SPEND": return "使用奖励时间"
    case "ADJUST", "USED":
        let who = entry.reason == "USED" ? "家长记录用掉" : entry.minutes < 0 ? "家长扣除" : "家长奖励"
        return (entry.note ?? "").isEmpty ? who : "\(who) · \(entry.note!)"
    default: return entry.reason
    }
}

// MARK: - Settings: children, parents, pairing, devices, account

struct ParentSettings: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.dismiss) private var dismiss
    @State private var editingChild: ChildDraft?
    @State private var code: PairingCode?
    @State private var devices: [DeviceRecord] = []
    @State private var confirmingSignOut = false
    @State private var deletingChild: RemoteChild?

    var body: some View {
        NavigationStack {
            Form {
                Section("孩子") {
                    ForEach(store.children) { child in
                        Button { editingChild = ChildDraft(child) } label: {
                            HStack { Avatar(child: child, size: 32); Text(child.name).foregroundStyle(Color.ink); Spacer(); Text("\(child.grade) 年级").foregroundStyle(Color.ink2) }
                        }
                        .swipeActions { Button("删除", role: .destructive) { deletingChild = child } }
                    }
                    Button { editingChild = ChildDraft() } label: { Label("添加孩子", systemImage: "plus") }
                }
                FamilyParentsSection()
                Section {
                    if let code {
                        VStack(spacing: 6) {
                            Text(code.code).font(.system(size: 44, weight: .black, design: .monospaced)).kerning(6)
                            Text("在孩子的 iPad 上输入，10 分钟内有效").font(.footnote).foregroundStyle(Color.ink2)
                        }.frame(maxWidth: .infinity).padding(.vertical, 8)
                    }
                    Button(code == nil ? "生成配对码" : "重新生成") { Task { await perform(store) { code = try await store.pairingCode() } } }
                } header: { Text("连接孩子的 iPad") }
                Section("已连接的设备") {
                    ForEach(devices) { device in
                        HStack {
                            Image(systemName: device.role == "parent" ? "iphone" : "ipad.landscape")
                            VStack(alignment: .leading) {
                                Text(device.name.isEmpty ? (device.role == "parent" ? "家长手机" : "孩子 iPad") : device.name)
                                let detail = [device.accountName, device.self_ ? "这台设备" : nil].compactMap { $0 }.joined(separator: " · ")
                                if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(Color.ink3) }
                            }
                        }
                        .swipeActions { if !device.self_ { Button("断开", role: .destructive) { Task { await perform(store) { try await store.revoke(device.id); devices = try await store.devices() } } } } }
                    }
                }
                AccountSection()
                Section {
                    LabeledContent("服务器", value: store.session?.server ?? "")
                    Button("退出这台手机", role: .destructive) { confirmingSignOut = true }
                        .confirmationDialog(store.account == nil ? "退出后需要用家长密钥重新连接。" : "退出后需要用手机号和密码重新登录。", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                            Button("退出", role: .destructive) { store.signOut() }
                            Button("取消", role: .cancel) {}
                        }
                }
            }
            .feltList()
            .navigationTitle("设置")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .task { devices = (try? await store.devices()) ?? [] }
            .sheet(item: $editingChild) { ChildEditor(draft: $0) }
            .alert("删除\(deletingChild?.name ?? "")的全部数据？", isPresented: Binding(get: { deletingChild != nil }, set: { if !$0 { deletingChild = nil } })) {
                Button("删除", role: .destructive) { if let child = deletingChild { Task { await perform(store) { try await store.deleteChild(child.id) } } } }
                Button("取消", role: .cancel) {}
            } message: { Text("会删除这个孩子的作业、照片、录音、录像、批改和奖励，不能恢复。") }
        }
    }
}

struct ChildDraft: Identifiable {
    var id = UUID()
    var name = ""
    var grade = 2
    var isNew = true
    init() {}
    init(_ child: RemoteChild) { id = child.id; name = child.name; grade = child.grade; isNew = false }
}

/// The voice teacher's notes about a child, as the server returns them.
struct TeacherMemory: Decodable, Sendable {
    /// One conversation with the voice teacher, as the teacher summed it up in its own words (never the child's own
    /// words: audio and transcripts are not stored). The server keeps the latest 10.
    struct Conversation: Decodable, Sendable, Identifiable {
        var id: UUID
        /// The day it ended, in the family's time zone (`yyyy-MM-dd`).
        var date: String
        var endedAt: String
        var turns: Int
        var summary: String
        /// What the teacher and the child left for next time; empty when nothing was.
        var next: String
    }
    var card: String
    var sessions: Int
    var updatedAt: String?
    /// Nil from a server older than the three-part memory, which keeps no summaries.
    var conversations: [Conversation]?
    init(card: String, sessions: Int, updatedAt: String?, conversations: [Conversation]? = nil) {
        self.card = card; self.sessions = sessions; self.updatedAt = updatedAt; self.conversations = conversations
    }
}

/// Voiceprint for the voice teacher (`GET /v1/children/:id/voiceprint`): `available` is false when the server has no
/// speaker model; `enrolled` once the child has read the three sentences on the tablet.
struct VoiceprintState: Decodable, Sendable {
    var available: Bool
    var enabled: Bool
    var enrolled: Bool
    var enrolledAt: String?
}

/// 只听孩子的声音: a parent turns it on; the child enrolls on the tablet the next time they open 小熊老师.
struct VoiceprintSection: View {
    @EnvironmentObject private var store: HomeworkStore
    let childID: UUID
    let name: String
    @State private var state: VoiceprintState?
    /// The switch position being saved: shown until the server answers.
    @State private var saving: Bool?
    /// A save or delete is waiting for the server: everything stays disabled, so requests cannot overlap and an
    /// older answer cannot overwrite a newer one.
    @State private var busy = false
    /// The request in flight, cancelled when the editor closes so a late answer changes nothing.
    @State private var request: Task<Void, Never>?
    @State private var loadFailed = false
    @State private var confirmingReset = false

    var body: some View {
        Section {
            if let state {
                Toggle("只听\(name)的声音", isOn: Binding(get: { saving ?? state.enabled }, set: { on in save(on) }))
                    .disabled(!state.available || busy)
                if !state.available {
                    Text("服务器还没有安装声纹模型，暂时不能打开。").font(.callout).foregroundStyle(Color.ink2)
                } else if state.enabled && !state.enrolled {
                    Label("下次打开小熊老师时，请\(name)在平板上读三句话，录下声音。", systemImage: "mic").font(.callout).foregroundStyle(Color.ink2)
                } else if state.enrolled {
                    LabeledContent("声纹", value: enrolledText(state.enrolledAt))
                    if !state.enabled {
                        Text("已关闭，声纹还保存着，再打开不用重新录。").font(.callout).foregroundStyle(Color.ink2)
                    }
                    Button(state.enabled ? "重新录入" : "删除声纹", role: .destructive) { confirmingReset = true }
                        .disabled(busy)
                        .confirmationDialog(state.enabled ? "删除现在的声纹？下次打开小熊老师时，\(name)要重新读三句话。" : "删除\(name)的声纹？再打开时要重新读三句话。",
                                            isPresented: $confirmingReset, titleVisibility: .visible) {
                            Button("删除", role: .destructive) {
                                run { try await store.clearVoiceprint(childID) }
                            }
                            Button("取消", role: .cancel) {}
                        }
                }
            } else if loadFailed {
                Button("没有读到声纹设置，点这里再试一次") { Task { await load() } }
            } else {
                Text("正在读取…").foregroundStyle(Color.ink2)
            }
        } header: { Text("声纹识别") } footer: {
            Text("打开后，小熊老师只听\(name)说话：旁边有人说话、看电视时不会被打断。很短的回答（“对”“嗯”）不检查。声纹是孩子的生物识别信息，打开即表示你同意在服务器上加密保存一串声音特征数字（不保存录音）；“删除声纹”或“重新录入”会删掉它。")
        }
        .task { await load() }
        // Also when a list scrolls the section away: `.task` reads the setting again when it comes back.
        .onDisappear { request?.cancel(); request = nil; saving = nil; busy = false }
    }

    private func load() async {
        loadFailed = false
        do { state = try await store.voiceprint(childID) } catch { loadFailed = state == nil }
    }

    /// Turns it on or off; the switch then shows what the server stored.
    private func save(_ on: Bool) {
        guard !busy else { return }
        saving = on
        run { try await store.setVoiceprint(childID, enabled: on) }
    }

    /// One request at a time, failed or not: `busy` is cleared only once it is answered.
    /// The server's answer is applied only while the editor is open; closing it cancels the request.
    private func run(_ call: @escaping () async throws -> VoiceprintState) {
        guard !busy else { saving = nil; return }
        busy = true
        request = Task {
            await perform(store) {
                let answer = try await call()
                try Task.checkCancellation()
                state = answer
            }
            guard !Task.isCancelled else { return }
            saving = nil
            busy = false
            request = nil
        }
    }

    private func enrolledText(_ iso: String?) -> String {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let iso, let date = parser.date(from: iso) else { return "已录入" }
        let format = DateFormatter()
        format.locale = Locale(identifier: "zh_CN")
        format.timeZone = store.timeZone
        format.dateFormat = "M月d日录入"
        return format.string(from: date)
    }
}

/// Saved conversation audio (`GET /v1/children/:id/recordings`), for testing the voice teacher. `available` is false
/// unless the server sets TEACHER_RECORDINGS_DAYS; `days` is how long a recording is kept.
struct RecordingState: Decodable, Sendable {
    var available: Bool
    var enabled: Bool
    var days: Int
    var sentences: Int
    var bytes: Int
    var oldestDay: String?
}

/// 保存对话录音 (测试用): shown when the server allows it, while a parent's yes is on record, or while recordings are kept. A parent turns it
/// on per child; each sentence the child says to 小熊老师 is kept on the server for `days` days so the team can replay
/// it to test recognition and voiceprint. Once the server stops allowing it, what was kept can still be deleted here.
struct RecordingSection: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.scenePhase) private var scenePhase
    let childID: UUID
    let name: String
    @State private var state: RecordingState?
    @State private var loadFailed = false
    /// A change was sent but neither its answer nor the setting afterwards could be read.
    @State private var unsure = false
    @State private var saving: Bool?
    @State private var busy = false
    @State private var request: Task<Void, Never>?
    @State private var confirmingDelete = false
    @State private var confirmingOn = false
    /// Counts reads and changes: an answer is shown only if nothing newer was started since, so a slow read never
    /// overwrites what a later change or read says.
    @State private var generation = 0
    /// A deletion that failed or got no answer: shown until a deletion is confirmed. Reading the count does not clear
    /// it, since the server takes recordings out of that count before it has finished deleting them.
    @State private var deleteUnconfirmed = false

    var body: some View {
        Group {
            // Also while the server has it off: kept recordings can be deleted, and a yes given before can be taken back.
            if let state, state.available || state.enabled || state.sentences > 0 {
                Section {
                    if state.available || state.enabled {
                        // Turning it on is asked again, on its own (the editor's Cancel does not undo it); turning it off is at once.
                        Toggle("保存\(name)和小熊老师的对话录音", isOn: Binding(get: { saving ?? state.enabled }, set: { on in if on { confirmingOn = true } else { save(false) } }))
                            // With the feature off on the server, the switch can only be turned off.
                            .disabled(busy || (!state.available && !(saving ?? state.enabled)))
                            .confirmationDialog("开始保存\(name)和小熊老师的对话录音？", isPresented: $confirmingOn, titleVisibility: .visible) {
                                Button("开始保存") { save(true) }
                                Button("取消", role: .cancel) {}
                            } message: {
                                Text("马上生效，不用再点“保存”。每句话的录音和识别出的文字存在服务器上，旁边其他人的声音也可能被录进去（即使声纹没让小熊回答他们）。服务器上的到期自动删除；测试时下载到开发者电脑上的副本不会跟着删除，要删请直接告诉开发者。随时可以回来关掉或删除。")
                            }
                    }
                    if !state.available {
                        Text("服务器已经关掉了录音功能，现在不会保存新的录音。").foregroundStyle(Color.ink2)
                    }
                    LabeledContent("已保存", value: state.sentences > 0 ? "\(state.sentences) 句，\(megabytes(state.bytes))" : "没有")
                    if deleteUnconfirmed {
                        Text("上次删除没有确认完成，服务器上可能还留着录音。请再点一次“删除全部录音”。").foregroundStyle(.red)
                    }
                    // Not gated on the count: a sentence may have been saved since it was read, and deleting nothing is harmless.
                    Button("删除全部录音", role: .destructive) { confirmingDelete = true }
                        .disabled(busy)
                        .confirmationDialog("删除服务器上保存的\(name)的全部录音？删除后不能恢复。", isPresented: $confirmingDelete, titleVisibility: .visible) {
                            Button("删除", role: .destructive) { run(deleting: true) { try await store.clearRecordings(childID) } }
                            Button("取消", role: .cancel) {}
                        }
                } header: { Text("对话录音（测试用）") } footer: {
                    if state.available {
                        Text("打开后，\(name)对小熊老师说的每一句话都会保存在服务器上：录音，加上识别出的文字。旁边其他人说的话也可能被录进去，即使声纹没让小熊回答他们。每天的录音存满 \(state.days) 天，到期那天自动删除，用来测试和改进识别、判断说完和声纹。测试时录音会下载到开发者的电脑上回放：那份副本不会跟着到期或这里的删除一起删掉，要删请直接告诉开发者。请只在自己家测试时打开；随时可以关掉或删除。")
                    } else if state.enabled {
                        Text("这里还记着你同意过保存录音。关掉后，服务器以后重新打开录音功能也不会录\(name)。之前存的录音到期那天自动删除，也可以现在就删掉。")
                    } else {
                        Text("之前存的录音到期那天自动删除，也可以现在就删掉。")
                    }
                }
            } else if loadFailed || deleteUnconfirmed {
                Section {
                    if deleteUnconfirmed {
                        Text("上次删除没有确认完成，服务器上可能还留着\(name)的录音。").foregroundStyle(.red)
                        Button("再删一次", role: .destructive) { run(deleting: true) { try await store.clearRecordings(childID) } }.disabled(busy)
                    }
                    if loadFailed {
                        Button(unsure ? "不确定刚才的修改有没有生效，点这里重新读取" : "没有读到录音设置，点这里再试一次") { Task { await load() } }
                    }
                } header: { Text("对话录音（测试用）") }
            }
        }
        .task { await load() }
        // Another parent may have changed it while this phone was in the background: read it again on return.
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await load() } } }
        // A change already sent is not cancelled when the editor closes: turning recording off or deleting must reach
        // the server, and a failure still shows in the app-wide alert (`store.errorMessage`).
    }

    /// A server without this feature answers 404: then there is nothing to show. Any other failure offers a retry.
    private func load() async {
        loadFailed = false
        guard !busy else { return } // one read or change at a time; the controls are off meanwhile
        generation += 1
        let mine = generation
        busy = true
        defer { if generation == mine { busy = false } }
        // A change sent from an editor closed meanwhile is still on its way: show what it leaves, not what was before.
        await store.recordingsSettled(childID)
        do {
            let read = try await store.recordings(childID)
            guard generation == mine else { return }
            state = read; unsure = false
        } catch APIError.notFound {
            // Hidden only when nothing was changed here: after an unconfirmed change a 404 (say, the child is being
            // deleted) confirms nothing, so the retry stays.
            if generation == mine { state = nil; loadFailed = unsure }
        } catch {
            if generation == mine { loadFailed = state == nil }
        }
    }

    private func save(_ on: Bool) {
        guard !busy else { return }
        saving = on
        run { try await store.setRecordings(childID, enabled: on) }
    }

    /// A failed call may still have changed the server (the answer can be lost after it was saved): the switch then
    /// shows what the server says now, or, when that cannot be read either, that it is unknown.
    /// `deleting`: only the deletion's own answer clears `deleteUnconfirmed`; a read afterwards updates the setting and
    /// the count but says nothing about files still being deleted.
    private func run(deleting: Bool = false, _ call: @escaping @MainActor () async throws -> RecordingState) {
        guard !busy else { saving = nil; return }
        busy = true
        generation += 1 // a read still on its way does not overwrite what this change leaves
        request = Task {
            do {
                state = try await store.changeRecordings(childID, call)
                if deleting { deleteUnconfirmed = false }
            } catch {
                store.errorMessage = error.localizedDescription
                if deleting { deleteUnconfirmed = true }
                do { state = try await store.recordings(childID) } catch { state = nil; loadFailed = true; unsure = true }
            }
            saving = nil
            busy = false
            request = nil
        }
    }

    private func megabytes(_ bytes: Int) -> String {
        bytes < 1_048_576 ? "\(max(1, bytes / 1024)) KB" : String(format: "%.1f MB", Double(bytes) / 1_048_576)
    }
}

struct ChildEditor: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.dismiss) private var dismiss
    @State var draft: ChildDraft
    @State private var memory: TeacherMemory?
    @State private var confirmingClear = false
    var body: some View {
        NavigationStack {
            Form {
                TextField("昵称", text: $draft.name)
                Picker("年级", selection: $draft.grade) { ForEach(1...6, id: \.self) { Text("\($0) 年级").tag($0) } }
                if !draft.isNew {
                    Section {
                        if let notes = memory?.card, !notes.isEmpty {
                            Text(notes).font(.callout).foregroundStyle(Color.ink).textSelection(.enabled)
                            Button("清除记忆", role: .destructive) { confirmingClear = true }
                                .confirmationDialog("清除后小熊老师不再记得以前和\(draft.name)聊过什么。", isPresented: $confirmingClear, titleVisibility: .visible) {
                                    Button("清除", role: .destructive) {
                                        Task { await perform(store) { try await store.clearTeacherMemory(draft.id); memory = try await store.teacherMemory(draft.id) } }
                                    }
                                    Button("取消", role: .cancel) {}
                                }
                        } else {
                            Text(memory == nil ? "正在读取…" : "还没有记录。").foregroundStyle(Color.ink2)
                        }
                    } header: { Text("小熊老师的记忆") } footer: {
                        Text("每次语音对话结束后，小熊老师会把学了什么、哪里卡住记成几行小结，下次接着教；这份记忆不存对话原文。打开下面的“对话录音（测试用）”后，每句话的录音和识别出的文字会另外存在服务器上，到期自动删除。")
                    }
                    VoiceprintSection(childID: draft.id, name: draft.name)
                    // The saved name: consent and deletion act at once on this child, whatever the field says now.
                    RecordingSection(childID: draft.id, name: store.children.first { $0.id == draft.id }?.name ?? draft.name)
                }
            }
            .task { if !draft.isNew { memory = (try? await store.teacherMemory(draft.id)) ?? TeacherMemory(card: "", sessions: 0, updatedAt: nil) } }
            .feltList()
            .navigationTitle(draft.isNew ? "添加孩子" : "修改孩子")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await perform(store) { try await store.saveChild(id: draft.id, name: draft.name, grade: draft.grade); dismiss() } } }
                        .disabled(draft.name.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}
