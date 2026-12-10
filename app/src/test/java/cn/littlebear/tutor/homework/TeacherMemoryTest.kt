package cn.littlebear.tutor.homework

import org.junit.Assert.*
import org.junit.Test

/** The parent page reads conversation summaries from `GET /v1/children/:id/teacher-memory` (server/src/api.mjs `memoryReply`). */
class TeacherMemoryTest {
    @Test fun decodesConversationSummaries() {
        val reply = """
            {"card":"林林 8岁","sessions":3,"updatedAt":"2026-12-08T11:40:00.000Z","profile":{"nickname":"林林","age":8},"locked":[],"points":[],
             "conversations":[{"id":"6f1c2a52-1d0b-4b7e-9a51-0f3a8d2e7c11","date":"2026-12-08","startedAt":"2026-12-08T11:25:00.000Z",
               "endedAt":"2026-12-08T11:40:00.000Z","turns":14,"summary":"讲了 38+27 的进位，个位会了，十位还要练","next":"接着讲十位进位"},
              {"id":"0b9e4c1d-2f3a-4d5e-8a6b-7c8d9e0f1a2b","date":"2026-12-07","startedAt":"2026-12-07T10:00:00.000Z",
               "endedAt":"2026-12-07T10:05:00.000Z","turns":4,"summary":"背了三的乘法口诀","next":""}]}
        """.trimIndent()
        val memory = wireJson.decodeFromString(TeacherMemory.serializer(), reply)
        assertEquals(2, memory.conversations?.size)
        assertEquals(14, memory.conversations?.first()?.turns)
        assertEquals("接着讲十位进位", memory.conversations?.first()?.next)
        assertEquals("", memory.conversations?.last()?.next)
    }

    @Test fun anOlderServerHasNoSummaries() {
        val memory = wireJson.decodeFromString(TeacherMemory.serializer(), """{"card":"","sessions":0,"updatedAt":null}""")
        assertNull(memory.conversations)
    }
}
