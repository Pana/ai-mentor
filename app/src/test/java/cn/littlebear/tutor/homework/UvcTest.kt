package cn.littlebear.tutor.homework

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class UvcTest {
    private fun bytes(vararg v: Int) = ByteArray(v.size) { v[it].toByte() }
    private fun le16(v: Int) = intArrayOf(v and 0xff, v shr 8 and 0xff)
    private fun le32(v: Int) = intArrayOf(v and 0xff, v shr 8 and 0xff, v shr 16 and 0xff, v ushr 24 and 0xff)

    private fun iface(number: Int, subclass: Int) = intArrayOf(9, 0x04, number, 0, 1, 14, subclass, 0, 0)
    private fun vcHeader(bcd: Int) = intArrayOf(13, 0x24, 0x01, *le16(bcd), 0, 0, *le32(48_000_000), 1, 1)
    private fun mjpegFormat(index: Int, frames: Int) = intArrayOf(11, 0x24, 0x06, index, frames, 0, 1, 0, 0, 0, 0)
    private fun yuyvFormat(index: Int) = IntArray(27).also { it[0] = 27; it[1] = 0x24; it[2] = 0x04; it[3] = index }
    private fun frame(subtype: Int, index: Int, w: Int, h: Int, vararg intervals: Int): IntArray {
        val body = intArrayOf(0x24, subtype, index, 0, *le16(w), *le16(h), *le32(0), *le32(0), *le32(w * h * 2), *le32(intervals.first()), intervals.size) +
            intervals.flatMap { le32(it).toList() }
        return intArrayOf(body.size + 1, *body)
    }

    /** A camera like the Hikvision: control interface 0, streaming interface 1 with MJPEG (4K and 1080p) and YUYV. */
    private val raw = bytes(
        9, 0x02, 0, 0, 2, 1, 0, 0x80, 125, // configuration
        *iface(0, 1), *vcHeader(0x0110),
        *iface(1, 2),
        *mjpegFormat(1, 2),
        *frame(0x07, 1, 3840, 2160, 666_666, 1_000_000),
        *frame(0x07, 2, 1920, 1080, 333_333),
        *yuyvFormat(2),
        *frame(0x05, 1, 640, 480, 333_333), // an uncompressed frame: not MJPEG
        7, 0x05, 0x82, 0x02, 0x00, 0x02, 0, // bulk IN endpoint
    )

    @Test fun readsMjpegModesAndVersion() {
        val d = Uvc.parse(raw, 1)
        assertEquals(0x0110, d.bcdUvc)
        assertEquals(listOf("3840x2160@15", "1920x1080@30"), d.mjpeg.map { it.toString() })
        assertEquals(1, d.mjpeg[0].formatIndex); assertEquals(2, d.mjpeg[1].frameIndex)
        assertEquals(listOf(0x04), d.otherFormats)
        assertEquals(emptyList<UvcFrame>(), Uvc.parse(raw, 3).mjpeg) // another interface's descriptors
    }

    @Test fun choosesTheBiggestModeUpToTwelveMegapixels() {
        val f = { w: Int, h: Int -> UvcFrame(1, 1, w, h, 333_333, emptyList()) }
        assertEquals(f(3840, 2160), Uvc.choose(listOf(f(1920, 1080), f(3840, 2160), f(8000, 6000))))
        assertEquals(f(8000, 6000), Uvc.choose(listOf(f(8000, 6000))))
        assertNull(Uvc.choose(emptyList()))
    }

    @Test fun buildsTheProbeBlock() {
        assertEquals(26, Uvc.probeLength(0x0100)); assertEquals(34, Uvc.probeLength(0x0110)); assertEquals(48, Uvc.probeLength(0x0150))
        val p = Uvc.probe(34, UvcFrame(1, 2, 1920, 1080, 333_333, emptyList()), 333_333)
        assertEquals(34, p.size)
        assertArrayEquals(bytes(1, 0, 1, 2, *le32(333_333)), p.copyOf(8))
        val agreed = p.copyOf().also { System.arraycopy(bytes(*le32(7_372_800), *le32(16384)), 0, it, 18, 8) }
        assertEquals(7_372_800, Uvc.maxVideoFrameSize(agreed)); assertEquals(16384, Uvc.maxPayloadTransferSize(agreed))
    }

    private fun header(fid: Int, eof: Boolean = false, error: Boolean = false) = intArrayOf(2, 0x80 or fid or (if (eof) 2 else 0) or (if (error) 0x40 else 0))
    private fun UvcFrameAssembler.feed(requested: Int, vararg data: Int) = bytes(*data).let { transfer(it, it.size, requested) }

    @Test fun joinsPayloadsThatSpanSeveralTransfers() {
        // The Hikvision camera's case, which libuvc gets wrong: one payload over three 8-byte reads, a header only in
        // the first. Bytes like 5 or 0x82 later in the payload must not be read as headers.
        val a = UvcFrameAssembler(maxPayload = 1 shl 20)
        assertNull(a.feed(8, *header(0), 0xFF, 0xD8, 1, 2, 3, 4))
        assertNull(a.feed(8, 5, 0x82, 7, 8, 9, 10, 11, 12))
        assertNull(a.feed(8, 13, 0xFF, 0xD9)) // short: the payload ends, but its header had no EOF
        assertArrayEquals(bytes(0xFF, 0xD8, 1, 2, 3, 4, 5, 0x82, 7, 8, 9, 10, 11, 12, 13, 0xFF, 0xD9, 14), a.feed(8, *header(0, eof = true), 14))
        assertNull(a.feed(8)) // a zero-length packet between payloads
        // One payload per transfer works too, and a flipped FID ends a frame that had no EOF.
        assertNull(a.feed(8, *header(1), 0xFF, 0xD8, 9, 9))
        assertArrayEquals(bytes(0xFF, 0xD8, 9, 9), a.feed(8, *header(0), 0xFF, 0xD8, 7))
        assertArrayEquals(bytes(0xFF, 0xD8, 7, 8), a.feed(8, *header(0, eof = true), 8))
    }

    @Test fun aPayloadAtItsMaximumSizeEndsWithoutAShortTransfer() {
        val a = UvcFrameAssembler(maxPayload = 10)
        assertNull(a.feed(6, *header(0, eof = true), 0xFF, 0xD8, 1, 2)) // a full transfer, 6 of 10 bytes: the payload goes on
        assertArrayEquals(bytes(0xFF, 0xD8, 1, 2, 3, 4, 5, 6), a.feed(4, 3, 4, 5, 6)) // 10 bytes: it ends, no short transfer needed
        assertArrayEquals(bytes(0xFF, 0xD8, 7, 7), a.feed(10, *header(1, eof = true), 0xFF, 0xD8, 7, 7)) // the next one starts with a header
    }

    @Test fun dropsBrokenFrames() {
        val a = UvcFrameAssembler(maxPayload = 1 shl 20)
        // Error bit.
        assertNull(a.feed(8, *header(1, error = true), 0xFF, 0xD8, 1))
        assertNull(a.feed(8, *header(1, eof = true), 2))
        // Not a JPEG.
        assertNull(a.feed(8, *header(0, eof = true), 0x12, 0x34, 5, 6))
        // A payload that doesn't start with a header is skipped to its end, with the frame it was part of.
        assertNull(a.feed(4, 12, 0x82, 1, 2))
        assertNull(a.feed(4, *header(0, eof = true), 0xFF)) // continuation of the skipped payload: ignored
        assertNull(a.feed(4, 9))
        // Then frames carry on.
        assertArrayEquals(bytes(0xFF, 0xD8, 4, 4), a.feed(8, *header(1, eof = true), 0xFF, 0xD8, 4, 4))
    }

    @Test fun previewHelpers() {
        assertEquals(2, UsbCameras.sampleSize(3840)); assertEquals(1, UsbCameras.sampleSize(1920)); assertEquals(1, UsbCameras.sampleSize(640))
        // A 1920×1080 picture turned a quarter in a 1000×1000 canvas: 562.5 wide, 1000 tall, centred.
        val corners = floatArrayOf(0f, 0f, 1920f, 0f, 0f, 1080f, 1920f, 1080f).also { UsbCameras.fit(1000, 1000, 1920, 1080, 90).mapPoints(it) }
        val xs = corners.filterIndexed { i, _ -> i % 2 == 0 }; val ys = corners.filterIndexed { i, _ -> i % 2 == 1 }
        assertEquals(562.5f, xs.max() - xs.min(), 0.5f); assertEquals(1000f, ys.max() - ys.min(), 0.5f)
        assertEquals(500f, (xs.max() + xs.min()) / 2, 0.5f); assertEquals(500f, (ys.max() + ys.min()) / 2, 0.5f)
    }
}
