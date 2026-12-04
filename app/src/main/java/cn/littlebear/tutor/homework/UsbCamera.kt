package cn.littlebear.tutor.homework

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.hardware.usb.UsbRequest
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.TextureView
import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock

// ---------- USB desk camera, driven by the app itself ----------
//
// Some tablets' camera systems can't use a plugged-in UVC camera: the Xiaomi Pad 9 Pro's hides it from apps, and its
// external camera HAL then rejects the Hikvision camera's stream (the camera asks for a bigger frame buffer than the
// HAL allows). The libuvc-based libraries (UVCAndroid and its relatives) read the camera but assemble its frames
// wrongly: they take every bulk transfer for a whole payload, while this camera's payloads span many transfers.
// So the app talks UVC itself through UsbManager: it reads the camera's descriptors, negotiates an MJPEG mode
// (probe/commit), and joins payloads the way the UVC spec and Linux's uvcvideo do — a header only at a payload's
// start, the payload ending at a short transfer. Android's Java USB API has no isochronous transfers, so this covers
// cameras that stream over a bulk endpoint, which the Hikvision does. It also gets the camera's full 4K.

/** One MJPEG mode the camera offers. Intervals are in 100 ns units, as UVC gives them. */
data class UvcFrame(val formatIndex: Int, val frameIndex: Int, val width: Int, val height: Int, val defaultInterval: Int, val intervals: List<Int>) {
    val pixels get() = width.toLong() * height
    /** The shortest interval offered (the fastest frame rate), or the default when the camera lists none. */
    val fastestInterval get() = intervals.filter { it > 0 }.minOrNull() ?: defaultInterval
    override fun toString() = "${width}x$height@${if (fastestInterval > 0) 10_000_000 / fastestInterval else 0}"
}

/** What the camera's descriptors say: its UVC version, its MJPEG modes, and the subtypes of its other formats. */
data class UvcDescriptors(val bcdUvc: Int, val mjpeg: List<UvcFrame>, val otherFormats: List<Int>)

object Uvc {
    const val CLASS_VIDEO = 14
    const val SUBCLASS_CONTROL = 1
    const val SUBCLASS_STREAMING = 2

    private const val DESC_INTERFACE = 0x04
    private const val CS_INTERFACE = 0x24
    private const val VC_HEADER = 0x01
    private const val VS_FORMAT_MJPEG = 0x06
    private const val VS_FRAME_MJPEG = 0x07
    /** Every VS format subtype: a frame descriptor belongs to the format before it. */
    private val FORMATS = setOf(0x04, 0x06, 0x0A, 0x0C, 0x10, 0x12, 0x13, 0x16)

    private const val SET_CUR = 0x01
    private const val GET_CUR = 0x81
    const val VS_PROBE = 0x01
    const val VS_COMMIT = 0x02

    private fun u8(b: ByteArray, i: Int) = b[i].toInt() and 0xff
    private fun u16(b: ByteArray, i: Int) = u8(b, i) or (u8(b, i + 1) shl 8)
    fun u32(b: ByteArray, i: Int) = u16(b, i) or (u16(b, i + 2) shl 16)
    private fun put32(b: ByteArray, i: Int, v: Int) { for (k in 0..3) b[i + k] = (v ushr (8 * k)).toByte() }

    /** Reads the camera's configuration descriptors ([raw], as UsbDeviceConnection.getRawDescriptors gives them). */
    fun parse(raw: ByteArray, streamingInterface: Int): UvcDescriptors {
        var i = 0
        var iface = -1; var cls = -1; var sub = -1
        var bcd = 0x0100
        var mjpegFormat = -1
        val frames = mutableListOf<UvcFrame>()
        val other = mutableListOf<Int>()
        while (i + 2 <= raw.size) {
            val len = u8(raw, i)
            if (len < 2 || i + len > raw.size) break
            when (u8(raw, i + 1)) {
                DESC_INTERFACE -> if (len >= 9) { iface = u8(raw, i + 2); cls = u8(raw, i + 5); sub = u8(raw, i + 6) }
                CS_INTERFACE -> if (cls == CLASS_VIDEO && len >= 3) {
                    val subtype = u8(raw, i + 2)
                    if (sub == SUBCLASS_CONTROL && subtype == VC_HEADER && len >= 5) bcd = u16(raw, i + 3)
                    if (sub == SUBCLASS_STREAMING && iface == streamingInterface) when {
                        subtype == VS_FORMAT_MJPEG && len >= 4 -> mjpegFormat = u8(raw, i + 3)
                        subtype in FORMATS -> { other += subtype; mjpegFormat = -1 }
                        subtype == VS_FRAME_MJPEG && mjpegFormat >= 0 && len >= 26 -> {
                            val type = u8(raw, i + 25)
                            val count = if (type == 0) 3 else type // 0: continuous (min, max, step)
                            val intervals = (0 until count).mapNotNull { k -> (i + 26 + 4 * k).takeIf { it + 4 <= i + len }?.let { u32(raw, it) } }
                            val listed = if (type == 0) intervals.take(1) else intervals // continuous: the minimum is the fastest
                            frames += UvcFrame(mjpegFormat, u8(raw, i + 3), u16(raw, i + 5), u16(raw, i + 7), u32(raw, i + 21), listed)
                        }
                    }
                }
            }
            i += len
        }
        return UvcDescriptors(bcd, frames, other.distinct())
    }

    /** The mode to stream: the biggest MJPEG frame up to about 12 MP (photos keep their detail), else the smallest. */
    fun choose(frames: List<UvcFrame>, maxPixels: Long = 12_600_000): UvcFrame? =
        frames.filter { it.pixels <= maxPixels }.maxWithOrNull(compareBy<UvcFrame> { it.pixels }.thenBy { -it.fastestInterval })
            ?: frames.minByOrNull { it.pixels }

    /** The probe/commit block's length for the camera's UVC version. */
    fun probeLength(bcdUvc: Int) = when { bcdUvc >= 0x0150 -> 48; bcdUvc >= 0x0110 -> 34; else -> 26 }

    /** A probe block asking for [frame] at [interval], the frame interval fixed (bmHint bit 0). */
    fun probe(length: Int, frame: UvcFrame, interval: Int): ByteArray = ByteArray(length).also { b ->
        b[0] = 1
        b[2] = frame.formatIndex.toByte(); b[3] = frame.frameIndex.toByte()
        put32(b, 4, interval)
    }

    fun maxVideoFrameSize(probe: ByteArray) = u32(probe, 18)
    fun maxPayloadTransferSize(probe: ByteArray) = u32(probe, 22)

    fun setCur(c: UsbDeviceConnection, selector: Int, iface: Int, data: ByteArray, length: Int = data.size) =
        c.controlTransfer(UsbConstants.USB_DIR_OUT or UsbConstants.USB_TYPE_CLASS or 0x01, SET_CUR, selector shl 8, iface, data, length, 1000)

    fun getCur(c: UsbDeviceConnection, selector: Int, iface: Int, data: ByteArray) =
        c.controlTransfer(UsbConstants.USB_DIR_IN or UsbConstants.USB_TYPE_CLASS or 0x01, GET_CUR, selector shl 8, iface, data, data.size, 1000)
}

/**
 * Joins bulk transfers into JPEG frames, as UVC (and Linux's uvcvideo) defines it for bulk endpoints. A payload is one
 * or more transfers: a header at its start, then data; it ends with a short transfer, or once it reaches
 * [maxPayload] bytes. The header's FID bit flips with every new frame and its EOF bit marks a frame's last payload.
 * Frames with the error bit, or that don't start like a JPEG, are dropped.
 */
class UvcFrameAssembler(maxPayload: Int, private val maxFrame: Int = 32 shl 20) {
    private val maxPayload = if (maxPayload > 0) maxPayload else Int.MAX_VALUE
    private var buffer = ByteArray(1 shl 20)
    private var size = 0
    private var fid = -1
    private var bad = false
    private var inPayload = false
    private var skipping = false
    private var payloadBytes = 0
    private var headerInfo = 0

    /** Takes one transfer ([length] bytes of [data], [requested] asked for); returns a frame when this one finished it. */
    fun transfer(data: ByteArray, length: Int, requested: Int): ByteArray? {
        var done: ByteArray? = null
        var offset = 0
        if (!inPayload) {
            if (length <= 0) return null // a zero-length packet between payloads
            val header = data[0].toInt() and 0xff
            inPayload = true
            if (length < 2 || header < 2 || header > length) {
                skipping = true // not a header: drop this payload and the frame it belongs to
                bad = true
            } else {
                val info = data[1].toInt() and 0xff
                val f = info and 0x01
                // A new frame: the previous one ended without an EOF payload, or was already dropped.
                if (fid >= 0 && f != fid) { if (size > 0) done = finish() else bad = false }
                fid = f
                if (info and 0x40 != 0) bad = true
                headerInfo = info
                offset = header
            }
        }
        if (!skipping) append(data, offset, length - offset)
        payloadBytes += length
        if (length < requested || payloadBytes >= maxPayload) {
            if (!skipping && headerInfo and 0x02 != 0) finish()?.let { done = it }
            inPayload = false; skipping = false; payloadBytes = 0
        }
        return done
    }

    private fun append(data: ByteArray, from: Int, count: Int) {
        if (count <= 0) return
        if (size + count > maxFrame) { bad = true; return }
        if (size + count > buffer.size) buffer = buffer.copyOf(maxOf(size + count, buffer.size * 2).coerceAtMost(maxFrame))
        System.arraycopy(data, from, buffer, size, count)
        size += count
    }

    private fun finish(): ByteArray? {
        val ok = !bad && size >= 4 && buffer[0] == 0xFF.toByte() && buffer[1] == 0xD8.toByte()
        val frame = if (ok) buffer.copyOf(size) else null
        size = 0; bad = false
        return frame
    }
}

object UsbCameras {
    const val PERMISSION_ACTION = "cn.littlebear.tutor.USB_CAMERA_PERMISSION"

    private fun interfaces(device: UsbDevice) = (0 until device.interfaceCount).map(device::getInterface)

    fun bulkIn(intf: UsbInterface): UsbEndpoint? = (0 until intf.endpointCount).map(intf::getEndpoint)
        .firstOrNull { it.type == UsbConstants.USB_ENDPOINT_XFER_BULK && it.direction == UsbConstants.USB_DIR_IN }

    fun streaming(device: UsbDevice): UsbInterface? = interfaces(device)
        .firstOrNull { it.interfaceClass == Uvc.CLASS_VIDEO && it.interfaceSubclass == Uvc.SUBCLASS_STREAMING && bulkIn(it) != null }

    fun control(device: UsbDevice): UsbInterface? = interfaces(device)
        .firstOrNull { it.interfaceClass == Uvc.CLASS_VIDEO && it.interfaceSubclass == Uvc.SUBCLASS_CONTROL }

    /** A plugged-in UVC camera that streams over bulk, which the app can drive itself. Needs no USB permission. */
    fun find(context: Context): UsbDevice? = try {
        context.getSystemService(UsbManager::class.java)?.deviceList?.values?.firstOrNull { streaming(it) != null }
    } catch (_: Exception) { null }

    fun device(context: Context, name: String): UsbDevice? = try {
        context.getSystemService(UsbManager::class.java)?.deviceList?.get(name)
    } catch (_: Exception) { null }

    fun hasPermission(context: Context, device: UsbDevice) = context.getSystemService(UsbManager::class.java)?.hasPermission(device) == true

    /** Shows the system's "allow access to the USB device" dialog; the answer arrives as [PERMISSION_ACTION]. */
    fun requestPermission(context: Context, device: UsbDevice) {
        val intent = Intent(PERMISSION_ACTION).setPackage(context.packageName)
        // The system adds the answer to the intent, so it must be mutable (and explicit, which setPackage makes it).
        val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        runCatching { context.getSystemService(UsbManager::class.java)?.requestPermission(device, PendingIntent.getBroadcast(context, 0, intent, flags)) }
    }

    /** Matrix drawing a [bw]×[bh] bitmap turned [degrees] clockwise, fitted and centred in a [cw]×[ch] canvas. */
    fun fit(cw: Int, ch: Int, bw: Int, bh: Int, degrees: Int): Matrix {
        val turned = degrees % 180 != 0
        val contentW = if (turned) bh else bw
        val contentH = if (turned) bw else bh
        val scale = minOf(cw.toFloat() / contentW, ch.toFloat() / contentH)
        return Matrix().apply {
            postTranslate(-bw / 2f, -bh / 2f)
            postRotate(degrees.toFloat())
            postScale(scale, scale)
            postTranslate(cw / 2f, ch / 2f)
        }
    }

    /** JPEG decode scale for the live picture: halves until the width is under twice [target]. */
    fun sampleSize(width: Int, target: Int = 1280): Int {
        var s = 1
        while (width / (s * 2) >= target) s *= 2
        return s
    }
}

/** The live picture and stills from a desk camera, as the desk camera panel uses them. */
internal interface DeskSession {
    /** The panel's TextureView has its surface: start showing the picture in it. */
    fun attach(view: TextureView)
    /** The view's size or the rotation (kept in its tag) changed. */
    fun layout(view: TextureView)
    /** The view's surface is going away. */
    fun detach() {}
    /** Takes one JPEG (no orientation applied); [done] runs on the main thread, with null when it failed. */
    fun capture(done: (ByteArray?) -> Unit)
    fun close()
}

/**
 * One UVC camera driven by the app: a reader thread negotiates the mode and reads frames; a painter thread decodes the
 * newest frame at a reduced size and draws it into the TextureView. A photo is the next whole frame after the tap,
 * straight from the camera (MJPEG frames are JPEGs), but none from the first [SETTLE_MS]: the camera is still
 * focusing then (its first frame on the Xiaomi Pad was blurred).
 */
@SuppressLint("MissingPermission")
internal class UsbDeskCameraSession(private val context: Context, private val device: UsbDevice, private val onStatus: (DeskStatus) -> Unit) : DeskSession {
    private val usb = context.getSystemService(UsbManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var running = false
    @Volatile private var closed = false
    @Volatile private var view: TextureView? = null
    @Volatile private var rotation = 0
    @Volatile private var mode: UvcFrame? = null
    private val newest = AtomicReference<ByteArray?>()
    private val paintSignal = Object()
    private val captureLock = Any()
    private var pending: ((ByteArray?) -> Unit)? = null
    private var started = false

    private fun note(line: String) = deskLog("usb ${device.productName ?: device.deviceName}: $line")
    private fun post(status: DeskStatus) = main.post { if (!closed) onStatus(status) }

    override fun attach(view: TextureView) {
        this.view = view
        layout(view)
        view.setTransform(null)
        if (started) return
        started = true; running = true
        Thread(::read, "usb-camera-read").start()
        Thread(::paint, "usb-camera-paint").start()
    }

    override fun layout(view: TextureView) { rotation = view.tag as? Int ?: 0 }

    override fun detach() { view = null }

    override fun capture(done: (ByteArray?) -> Unit) {
        val taken = synchronized(captureLock) { if (pending != null || !running) false else { pending = done; true } }
        if (!taken) { main.post { done(null) }; return }
        // No frame within 4 s (focus settling included): give up, so the button doesn't stay on "正在拍…".
        main.postDelayed({
            val late = synchronized(captureLock) { pending.takeIf { it === done }?.also { pending = null } }
            if (late != null) { note("capture timed out"); late(null) }
        }, 4000)
    }

    override fun close() {
        closed = true
        running = false
        view = null
        synchronized(paintSignal) { paintSignal.notifyAll() }
        val left = synchronized(captureLock) { pending.also { pending = null } }
        left?.let { d -> main.post { d(null) } }
    }

    private fun fail(why: String) { note("failed: $why"); post(DeskStatus.FAILED); running = false }

    private fun read() {
        // A previous session on the same camera may still be letting go of it (its read times out within a second).
        if (!deviceLock.tryLock(3, TimeUnit.SECONDS)) return fail("camera still busy")
        var connection: UsbDeviceConnection? = null
        var vs: UsbInterface? = null
        var vc: UsbInterface? = null
        var endpoint: UsbEndpoint? = null
        val requests = mutableListOf<UsbRequest>()
        try {
            vs = UsbCameras.streaming(device) ?: return fail("no bulk streaming interface")
            vc = UsbCameras.control(device)
            endpoint = UsbCameras.bulkIn(vs) ?: return fail("no bulk endpoint")
            val c = usb?.openDevice(device) ?: return fail("openDevice returned null (permission?)")
            connection = c
            // force = true detaches the system's uvcvideo driver, which holds the camera for the camera HAL.
            vc?.let { c.claimInterface(it, true) }
            if (!c.claimInterface(vs, true)) return fail("claimInterface(streaming) refused")
            c.setInterface(vs) // alternate setting 0: resets the camera's streaming state and the host's data toggles
            val raw = c.rawDescriptors ?: return fail("no raw descriptors")
            val d = Uvc.parse(raw, vs.id)
            val frame = Uvc.choose(d.mjpeg) ?: return fail("camera offers no MJPEG mode")
            mode = frame
            val length = Uvc.probeLength(d.bcdUvc)
            if (Uvc.setCur(c, Uvc.VS_PROBE, vs.id, Uvc.probe(length, frame, frame.fastestInterval)) < 0) return fail("probe SET_CUR failed")
            val agreed = ByteArray(length)
            val got = Uvc.getCur(c, Uvc.VS_PROBE, vs.id, agreed)
            if (got < 26) return fail("probe GET_CUR returned $got")
            if (Uvc.setCur(c, Uvc.VS_COMMIT, vs.id, agreed, got) < 0) return fail("commit SET_CUR failed")
            val maxPayload = Uvc.maxPayloadTransferSize(agreed)
            // Several requests stay queued, so the camera always has somewhere to send the next packet: one synchronous
            // read at a time left gaps that held it to 10 of its 15 fps at 4K. Each request takes one whole payload
            // (a payload ends with a short packet or at maxPayload), so the assembler sees payload boundaries.
            val size = (if (maxPayload in 1..(1 shl 20)) maxPayload else 64 shl 10).let { if (Build.VERSION.SDK_INT < 28) minOf(it, 16384) else it }
            val assembler = UvcFrameAssembler(maxPayload)
            repeat(QUEUED) {
                val buffer = ByteBuffer.allocate(size)
                val request = UsbRequest().takeIf { r -> r.initialize(c, endpoint) } ?: return fail("UsbRequest.initialize failed")
                request.clientData = buffer
                requests += request
                if (!request.queue(buffer)) return fail("UsbRequest.queue failed")
            }
            var lastFrame = SystemClock.elapsedRealtime()
            var firstAt = 0L
            var frames = 0; var total = 0; var bytes = 0L; var since = lastFrame
            while (running) {
                val done = try { c.requestWait(1000) } catch (_: TimeoutException) {
                    if (SystemClock.elapsedRealtime() - lastFrame > 4000) return fail(if (total == 0) "no frames in 4 s" else "frames stopped (unplugged?)")
                    continue
                }
                if (done == null) { if (running) return fail("request failed (unplugged?)") else break }
                val buffer = done.clientData as ByteBuffer
                val n = buffer.position()
                val jpeg = assembler.transfer(buffer.array(), n, size)
                buffer.clear()
                if (running && !done.queue(buffer)) return fail("frames stopped (unplugged?)")
                jpeg ?: continue
                val now = SystemClock.elapsedRealtime()
                lastFrame = now; frames++; total++; bytes += jpeg.size
                if (total == 1) {
                    firstAt = now
                    note("streaming $frame, first frame ${jpeg.size} bytes")
                    post(DeskStatus.RUNNING)
                }
                if (now - since >= 30_000) {
                    note("%.1f fps, %d KB/frame".format(frames * 1000.0 / (now - since), bytes / frames / 1024))
                    frames = 0; bytes = 0; since = now
                }
                val take = if (now - firstAt < SETTLE_MS) null else synchronized(captureLock) { pending.also { pending = null } }
                if (take != null) main.post { take(jpeg) }
                newest.set(jpeg)
                synchronized(paintSignal) { paintSignal.notifyAll() }
            }
        } catch (e: Exception) {
            fail("read threw $e")
        } finally {
            requests.forEach { runCatching { it.cancel() } }
            connection?.let { c ->
                // Tells a bulk camera to stop sending: CLEAR_FEATURE(ENDPOINT_HALT) on the streaming endpoint (UVC 1.1 §2.4.3).
                endpoint?.let { runCatching { c.controlTransfer(UsbConstants.USB_DIR_OUT or 0x02, 0x01, 0, it.address, null, 0, 500) } }
                vs?.let { runCatching { c.setInterface(it); c.releaseInterface(it) } }
                vc?.let { runCatching { c.releaseInterface(it) } }
                runCatching { c.close() }
            }
            requests.forEach { runCatching { it.close() } }
            deviceLock.unlock()
        }
    }

    private fun paint() {
        val paint = Paint(Paint.FILTER_BITMAP_FLAG)
        var reuse: Bitmap? = null
        var failures = 0
        while (running) {
            val jpeg = newest.getAndSet(null)
            if (jpeg == null) { synchronized(paintSignal) { if (running && newest.get() == null) paintSignal.wait(500) }; continue }
            val sample = UsbCameras.sampleSize(mode?.width ?: 1920)
            val bitmap = decode(jpeg, sample, reuse) ?: decode(jpeg, sample, null)
            if (bitmap == null) { if (failures++ == 0) note("preview decode failed (${jpeg.size} bytes)"); continue }
            reuse = bitmap
            val v = view ?: continue
            try {
                val canvas = v.lockCanvas() ?: continue
                try {
                    canvas.drawColor(Color.BLACK)
                    canvas.drawBitmap(bitmap, UsbCameras.fit(canvas.width, canvas.height, bitmap.width, bitmap.height, rotation), paint)
                } finally { v.unlockCanvasAndPost(canvas) }
            } catch (_: Exception) {} // the surface went away mid-draw
        }
    }

    private fun decode(jpeg: ByteArray, sample: Int, reuse: Bitmap?): Bitmap? = try {
        BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, BitmapFactory.Options().apply { inSampleSize = sample; inMutable = true; inBitmap = reuse })
    } catch (_: IllegalArgumentException) { null }

    companion object {
        /** One session at a time holds the camera; a new one waits for the old one to let go. */
        private val deviceLock = ReentrantLock()
        /** Requests kept queued on the bulk endpoint (about 1.2 MB at the Hikvision camera's 200 KB payloads). */
        private const val QUEUED = 6
        /** How long after the first frame a photo may be taken: the camera focuses in about a second. */
        const val SETTLE_MS = 1500L
    }
}
