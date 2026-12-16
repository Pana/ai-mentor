package cn.littlebear.tutor.homework

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.serialization.Serializable

/** The mistake book for a child, as `GET /v1/children/:id/practice` returns it (server/src/api.mjs `practiceSummary`). */
@Serializable data class PracticeReport(val weak: List<PracticePoint> = emptyList(), val practised: Int = 0,
    val points: List<PracticePoint> = emptyList(), val marks: Map<String, Map<String, String>> = emptyMap())

@Serializable data class PracticePoint(val point: String, val subject: String = "", val skill: String = "", val attempts: Int = 0,
    val wrong: Int = 0, val weak: Boolean = false, val lastAt: String = "", val lastWrong: String? = null)

/**
 * The voice teacher's notes about a child. `conversations` is null from a server older than the three-part memory,
 * which keeps no summaries.
 */
@Serializable data class TeacherMemory(val card: String = "", val sessions: Int = 0, val updatedAt: String? = null,
    val conversations: List<TeacherConversation>? = null)

/**
 * One conversation with the voice teacher, as the teacher summed it up in its own words (never the child's own words:
 * audio and transcripts are not stored). `date` is the day it ended in the family's time zone; `next` is what was left
 * for next time, empty when nothing was. The server keeps the latest 10.
 */
@Serializable data class TeacherConversation(val id: String, val date: String = "", val endedAt: String = "", val turns: Int = 0,
    val summary: String = "", val next: String = "")

/**
 * 小熊老师 for parents: what the child got wrong with the voice teacher (the mistake book), the times table they
 * know, what recent conversations were about, and the teacher's own notes. Opened from the 作业 page for the selected child.
 */
@Composable fun ParentTeacherReport(child: RemoteChild, onBack: () -> Unit) {
    val store = LocalStore.current
    val state by store.state.collectAsStateWithLifecycle()
    var report by remember { mutableStateOf<PracticeReport?>(null) }
    var memory by remember { mutableStateOf<TeacherMemory?>(null) }
    var failed by remember { mutableStateOf(false) }
    var showMastered by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<TeacherConversation?>(null) }
    LaunchedEffect(child.id) {
        val loaded = runCatching { store.practice(child.id) }.getOrNull()
        report = loaded; failed = loaded == null
        memory = runCatching { store.teacherMemory(child.id) }.getOrDefault(TeacherMemory())
    }
    FormScaffold("小熊老师 · ${child.name}", onBack) {
        val r = report
        when {
            r == null -> FormSection { Text(if (failed) "没有读到练习记录，返回后再试一次。" else "正在读取…", color = Palette.ink2) }
            r.practised == 0 -> FormSection {
                Text("还没有练习记录。${child.name}和小熊老师练乘法口诀时，每次回答都会记在这里，答错的会列出来。", color = Palette.ink2)
            }
            else -> {
                FormSection("还没掌握", "最近三次里答错过的知识点。小熊老师下次会先练这些。") {
                    if (r.weak.isEmpty()) Text("最近练过的都掌握了", color = Palette.pine, fontWeight = FontWeight.Bold)
                    r.weak.forEach { p ->
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(p.point, fontSize = 17.sp, fontWeight = FontWeight.Bold, color = Palette.ink)
                            Text(practiceDetail(p, state.timeZone), fontSize = 14.sp, color = Palette.ink2)
                        }
                    }
                }
                r.marks["times_table"]?.takeIf { it.isNotEmpty() }?.let { cells ->
                    FormSection("乘法口诀") {
                        Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), contentAlignment = Alignment.Center) { TimesTableGrid(cells) }
                        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                            Legend(Palette.pineSoft, Palette.pine, "背会了")
                            Legend(Palette.redPen.copy(alpha = 0.1f), Palette.redPen, "要多练")
                            Legend(Palette.card, Palette.ink3, "还没练")
                        }
                    }
                }
                val mastered = r.points.filter { !it.weak }
                if (mastered.isNotEmpty()) FormSection(footer = "最近三次都答对的知识点。只算最近 90 天。") {
                    Text((if (showMastered) "▾ " else "▸ ") + "已经掌握 ${mastered.size} 个", fontWeight = FontWeight.Bold, color = Palette.ink,
                        modifier = Modifier.fillMaxWidth().clickable { showMastered = !showMastered })
                    if (showMastered) mastered.forEach { p ->
                        Row { Text(p.point, Modifier.weight(1f), color = Palette.ink); Text("练了 ${p.attempts} 次", color = Palette.ink2) }
                    }
                }
            }
        }
        memory?.conversations?.let { conversations ->
            FormSection("最近的对话", "每次聊完，小熊老师用自己的话记一句聊了什么、下次接着做什么，只留最近 10 次。这些小结里没有录音，也没有孩子的原话。如果在家长端（iPhone 或 iPad）孩子的设置里打开了“对话录音（测试用）”，每句话的录音和识别出的文字另外存在服务器上，要在那里关掉或删除。") {
                if (conversations.isEmpty()) Text("还没有对话记录。${child.name}和小熊老师聊完一次，这里会记下聊了什么。", color = Palette.ink2)
                conversations.forEach { c ->
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(conversationTime(c, state.timeZone), Modifier.weight(1f), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = Palette.ink2)
                            Text("删除", fontSize = 14.sp, color = Palette.redPen, modifier = Modifier.clickable { deleting = c }.padding(start = 12.dp, top = 4.dp, bottom = 4.dp))
                        }
                        Text(c.summary, fontSize = 15.sp, color = Palette.ink)
                        if (c.next.isNotBlank()) Text("下次：${c.next}", fontSize = 13.sp, color = Palette.pine)
                    }
                }
            }
        }
        FormSection("小熊老师的记忆", "每次语音对话结束后，小熊老师记下学了什么、哪里卡住，下次接着教。这份记忆里没有录音，也没有对话原文；测试用的对话录音另算，见上面。") {
            val card = memory?.card.orEmpty()
            Text(if (card.isNotBlank()) card else if (memory == null) "正在读取…" else "还没有记录。",
                color = if (card.isNotBlank()) Palette.ink else Palette.ink2, fontSize = 15.sp)
        }
    }
    deleting?.let { c ->
        AlertDialog(onDismissRequest = { deleting = null }, title = { Text("删除这次对话的记录？") },
            text = { Text("小熊老师以后也不会再看到这条记录。") },
            confirmButton = { TextButton({
                deleting = null
                store.launch {
                    deleteTeacherConversation(child.id, c.id)
                    memory = memory?.let { m -> m.copy(conversations = m.conversations?.filterNot { it.id == c.id }) }
                }
            }) { Text("删除", color = Palette.redPen) } },
            dismissButton = { TextButton({ deleting = null }) { Text("取消") } })
    }
}

/** 12月8日 19:40 · 聊了 14 句 */
private fun conversationTime(c: TeacherConversation, zone: String): String {
    val day = runCatching { DateTimeFormatter.ofPattern("M月d日 HH:mm").withZone(ZoneId.of(zone)).format(Instant.parse(c.endedAt)) }.getOrDefault(c.date)
    return if (c.turns > 0) "$day · 聊了 ${c.turns} 句" else day
}

/** 乘法口诀表 for a phone: the 45 cells in the usual staircase, coloured by what the child knows; no products. */
@Composable private fun TimesTableGrid(cells: Map<String, String>) {
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        for (b in 1..9) Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            for (a in 1..b) {
                val mark = cells["${a}x$b"]
                val (fill, ink) = when (mark) {
                    "ok" -> Palette.pineSoft to Palette.pine
                    "weak" -> Palette.redPen.copy(alpha = 0.1f) to Palette.redPen
                    else -> Palette.card to Palette.ink3
                }
                Box(Modifier.size(width = 34.dp, height = 28.dp).background(fill, RoundedCornerShape(6.dp)).border(1.dp, Palette.line, RoundedCornerShape(6.dp)),
                    contentAlignment = Alignment.Center) {
                    Text("$a×$b", fontSize = 11.sp, color = ink, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@Composable private fun Legend(fill: Color, ink: Color, text: String) = Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
    Box(Modifier.size(16.dp).background(fill, RoundedCornerShape(4.dp)).border(1.dp, Palette.line, RoundedCornerShape(4.dp)))
    Text(text, fontSize = 13.sp, color = ink)
}

private fun practiceDetail(p: PracticePoint, zone: String): String {
    val parts = mutableListOf("练了 ${p.attempts} 次，错 ${p.wrong} 次")
    p.lastWrong?.let { parts += if (it.isEmpty()) "最近一次说不会" else "最近一次答成 $it" }
    runCatching { DateTimeFormatter.ofPattern("M月d日").withZone(ZoneId.of(zone)).format(Instant.parse(p.lastAt)) }.getOrNull()?.let { parts += it }
    return parts.joinToString(" · ")
}
