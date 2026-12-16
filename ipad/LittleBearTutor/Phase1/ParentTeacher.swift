import SwiftUI

/// The mistake book for a child, as `GET /v1/children/:id/practice` returns it (server/src/api.mjs `practiceSummary`).
struct PracticeReport: Decodable, Sendable {
    struct Point: Decodable, Sendable, Identifiable {
        var point: String
        var subject: String
        var skill: String
        var attempts: Int
        var wrong: Int
        var weak: Bool
        var lastAt: String
        var lastWrong: String?
        var id: String { point }
    }
    var weak: [Point]
    var practised: Int
    var points: [Point]
    /// Per skill, what its board shows: `times_table` → `["3x7": "weak", "2x2": "ok"]`.
    var marks: [String: [String: String]]
}

/// 小熊老师 for parents: what the child got wrong with the voice teacher (the mistake book), the times table they
/// know, what recent conversations were about, and the teacher's own notes. Opened from the 作业 page for the selected child.
struct ParentTeacherReport: View {
    @EnvironmentObject private var store: HomeworkStore
    @Environment(\.dismiss) private var dismiss
    let child: RemoteChild
    @State private var report: PracticeReport?
    @State private var memory: TeacherMemory?
    @State private var failed = false

    var body: some View {
        NavigationStack {
            List {
                if let report {
                    if report.practised == 0 {
                        Section {
                            Text("还没有练习记录。\(child.name)和小熊老师练乘法口诀时，每次回答都会记在这里，答错的会列出来。").foregroundStyle(Color.ink2)
                        }
                    } else {
                        weakSection(report)
                        if let cells = report.marks["times_table"], !cells.isEmpty { timesTableSection(cells) }
                        masteredSection(report)
                    }
                } else {
                    Section { Text(failed ? "没有读到练习记录，下拉再试一次。" : "正在读取…").foregroundStyle(Color.ink2) }
                }
                if let conversations = memory?.conversations { conversationsSection(conversations) }
                memorySection
            }
            .feltList()
            .navigationTitle("小熊老师")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .task { await load() }
            .refreshable { await load() }
        }
    }

    private func weakSection(_ report: PracticeReport) -> some View {
        Section {
            if report.weak.isEmpty {
                Label("最近练过的都掌握了", systemImage: "checkmark.seal").foregroundStyle(Color.pine)
            }
            ForEach(report.weak) { point in
                VStack(alignment: .leading, spacing: 3) {
                    Text(point.point).font(.headline).foregroundStyle(Color.ink)
                    Text(detail(point)).font(.subheadline).foregroundStyle(Color.ink2)
                }
                .padding(.vertical, 2)
            }
        } header: { Text("还没掌握") } footer: {
            Text("最近三次里答错过的知识点。小熊老师下次会先练这些。")
        }
    }

    private func timesTableSection(_ cells: [String: String]) -> some View {
        Section {
            TimesTableView(focus: "", reveal: false, marks: cells, compact: true)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            HStack(spacing: 16) {
                legend(Color.pineSoft, Color.pine, "背会了")
                legend(Color.redPen.opacity(0.1), Color.redPen, "要多练")
                legend(Color.card, Color.ink3, "还没练")
            }
            .font(.footnote)
        } header: { Text("乘法口诀") }
    }

    @ViewBuilder private func masteredSection(_ report: PracticeReport) -> some View {
        let mastered = report.points.filter { !$0.weak }
        if !mastered.isEmpty {
            Section {
                DisclosureGroup("已经掌握 \(mastered.count) 个") {
                    ForEach(mastered) { point in
                        LabeledContent(point.point, value: "练了 \(point.attempts) 次")
                    }
                }
            } footer: { Text("最近三次都答对的知识点。只算最近 90 天。") }
        }
    }

    /// 最近的对话: what each conversation was about, in the teacher's words. Swipe to delete one.
    private func conversationsSection(_ conversations: [TeacherMemory.Conversation]) -> some View {
        Section {
            if conversations.isEmpty {
                Text("还没有对话记录。\(child.name)和小熊老师聊完一次，这里会记下聊了什么。").foregroundStyle(Color.ink2)
            }
            ForEach(conversations) { conversation in
                VStack(alignment: .leading, spacing: 4) {
                    Text(when(conversation)).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink2)
                    Text(conversation.summary).font(.callout).foregroundStyle(Color.ink).textSelection(.enabled)
                    if !conversation.next.isEmpty {
                        Label("下次：\(conversation.next)", systemImage: "arrow.turn.down.right")
                            .font(.footnote).foregroundStyle(Color.pine)
                    }
                }
                .padding(.vertical, 2)
                .swipeActions {
                    Button("删除", role: .destructive) {
                        Task { await perform(store) {
                            try await store.deleteTeacherConversation(child.id, conversation.id)
                            memory?.conversations?.removeAll { $0.id == conversation.id }
                        } }
                    }
                }
            }
        } header: { Text("最近的对话") } footer: {
            Text("每次聊完，小熊老师用自己的话记一句聊了什么、下次接着做什么，只留最近 10 次。这些小结里没有录音，也没有孩子的原话；左滑删除只删小结。如果在“设置 › 孩子”里打开了“对话录音（测试用）”，每句话的录音和识别出的文字另外存在服务器上，要在那里关掉或删除。")
        }
    }

    /// 12月8日 19:40 · 聊了 14 句
    private func when(_ conversation: TeacherMemory.Conversation) -> String {
        var parts = [day(conversation.endedAt, format: "M月d日 HH:mm") ?? conversation.date]
        if conversation.turns > 0 { parts.append("聊了 \(conversation.turns) 句") }
        return parts.joined(separator: " · ")
    }

    private var memorySection: some View {
        Section {
            if let notes = memory?.card, !notes.isEmpty {
                Text(notes).font(.callout).foregroundStyle(Color.ink).textSelection(.enabled)
            } else {
                Text(memory == nil ? "正在读取…" : "还没有记录。").foregroundStyle(Color.ink2)
            }
        } header: { Text("小熊老师的记忆") } footer: {
            Text("每次语音对话结束后，小熊老师记下学了什么、哪里卡住，下次接着教。这份记忆里没有录音和对话原文；测试用的对话录音另算（见上面）。可以在“设置 › 孩子”里清除。")
        }
    }

    private func legend(_ fill: Color, _ ink: Color, _ text: String) -> some View {
        HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 4).fill(fill).frame(width: 16, height: 16)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.line, lineWidth: 1))
            Text(text).foregroundStyle(ink)
        }
    }

    private func detail(_ point: PracticeReport.Point) -> String {
        var parts = ["练了 \(point.attempts) 次，错 \(point.wrong) 次"]
        if let given = point.lastWrong { parts.append(given.isEmpty ? "最近一次说不会" : "最近一次答成 \(given)") }
        if let day = day(point.lastAt) { parts.append(day) }
        return parts.joined(separator: " · ")
    }

    private func day(_ iso: String, format pattern: String = "M月d日") -> String? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = parser.date(from: iso) else { return nil }
        let format = DateFormatter()
        format.locale = Locale(identifier: "zh_CN")
        format.timeZone = store.timeZone
        format.dateFormat = pattern
        return format.string(from: date)
    }

    private func load() async {
        async let practice = try? store.practice(child.id)
        async let notes = try? store.teacherMemory(child.id)
        let (loaded, card) = await (practice, notes)
        report = loaded ?? report
        failed = loaded == nil
        memory = card ?? memory ?? TeacherMemory(card: "", sessions: 0, updatedAt: nil)
    }
}
