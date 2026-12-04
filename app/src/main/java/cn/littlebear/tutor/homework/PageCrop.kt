package cn.littlebear.tutor.homework

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.util.Log
import java.nio.FloatBuffer

/**
 * Cuts the homework out of a desk-camera photo, so the page gets the upload's pixels instead of the desk around it.
 * Never cuts into the page: when unsure it keeps more desk, or the whole photo.
 *
 * The page is found by a small segmentation model (assets/page-gate.onnx: Flattener's page detector, Apache-2.0, see
 * page-gate-LICENSE.txt) run with ONNX Runtime. Classic edge and quad finding failed on real photos: an open textbook
 * has curved edges and lies on other things. The model gives a page probability for every cell of a 144×192 portrait
 * grid; [plan] turns that into an upright box. The box is not straightened (the iPad does that when it is sure).
 */
object PageCrop {
    /** The model's input, portrait: a landscape photo is turned a quarter for it (it was trained on portrait pages,
     * and found the open book far better that way than stretched). */
    const val MODEL_W = 144
    const val MODEL_H = 192

    /** Less than this share of the photo is more likely a picture on the page than the page: keep the whole photo. */
    const val MIN_AREA = 0.08
    /** A page this big, or touching three sides, fills the frame already. */
    const val MAX_AREA = 0.85
    /** A cut that keeps more than this share of the photo isn't worth it. */
    const val MAX_KEPT = 0.92

    /** A box in the photo, as shares (0…1) of its width and height. */
    data class Box(val left: Double, val top: Double, val right: Double, val bottom: Double) {
        val area get() = (right - left) * (bottom - top)
        fun pixels(width: Int, height: Int) = Rect(
            (left * width).toInt().coerceIn(0, width - 1), (top * height).toInt().coerceIn(0, height - 1),
            Math.ceil(right * width).toInt().coerceIn(1, width), Math.ceil(bottom * height).toInt().coerceIn(1, height))
    }

    /**
     * The box to keep, from page probabilities [p] on a [width]×[height] grid laid over the photo (row by row), or
     * null to keep the whole photo. Cells at 0.5 or more are page. The biggest connected patch is the page, together
     * with any other big patch (an open book's two pages can come apart at the fold). The box around them grows by 4%
     * and a cell each way, since the model's outline is coarse.
     */
    fun plan(p: FloatArray, width: Int, height: Int): Box? {
        require(p.size == width * height)
        val label = IntArray(p.size) // 0: not page or not visited yet
        val sizes = mutableListOf(0)
        val bounds = mutableListOf(intArrayOf())
        val stack = IntArray(p.size)
        for (start in p.indices) {
            if (p[start] < 0.5f || label[start] != 0) continue
            val id = sizes.size
            var top = 0; var count = 0
            var x0 = width; var y0 = height; var x1 = -1; var y1 = -1
            stack[top++] = start; label[start] = id
            while (top > 0) {
                val i = stack[--top]; count++
                val x = i % width; val y = i / width
                if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
                fun visit(j: Int) { if (p[j] >= 0.5f && label[j] == 0) { label[j] = id; stack[top++] = j } }
                if (x > 0) visit(i - 1); if (x < width - 1) visit(i + 1); if (y > 0) visit(i - width); if (y < height - 1) visit(i + width)
            }
            sizes += count; bounds += intArrayOf(x0, y0, x1 + 1, y1 + 1)
        }
        val biggest = sizes.maxOrNull() ?: 0
        if (biggest == 0) return null
        val total = p.size
        val kept = sizes.indices.filter { it > 0 && sizes[it] >= maxOf(0.02 * total, 0.2 * biggest) }
        val share = kept.sumOf { sizes[it] }.toDouble() / total
        val x0 = kept.minOf { bounds[it][0] }; val y0 = kept.minOf { bounds[it][1] }
        val x1 = kept.maxOf { bounds[it][2] }; val y1 = kept.maxOf { bounds[it][3] }
        val sides = listOf(x0 == 0, y0 == 0, x1 == width, y1 == height).count { it }
        if (share < MIN_AREA || share > MAX_AREA || sides >= 3) return null
        val mx = 0.04 * (x1 - x0) + 1; val my = 0.04 * (y1 - y0) + 1
        val box = Box(maxOf(0.0, x0 - mx) / width, maxOf(0.0, y0 - my) / height, minOf(width.toDouble(), x1 + mx) / width, minOf(height.toDouble(), y1 + my) / height)
        return box.takeIf { it.area <= MAX_KEPT }
    }

    /**
     * The model's input for [photo]: RGB in 0…1, channels first, MODEL_W×MODEL_H, the photo turned a quarter clockwise
     * when it is landscape. [small] is the photo already scaled to MODEL_W×MODEL_H (portrait) or MODEL_H×MODEL_W.
     */
    fun input(small: Bitmap): FloatArray {
        val turned = small.width > small.height
        val pixels = IntArray(small.width * small.height).also { small.getPixels(it, 0, small.width, 0, 0, small.width, small.height) }
        val plane = MODEL_W * MODEL_H
        val out = FloatArray(3 * plane)
        for (r in 0 until MODEL_H) for (c in 0 until MODEL_W) {
            // Turned clockwise, model row r is photo column r and model column c is photo row (height - 1 - c).
            val color = if (turned) pixels[(MODEL_W - 1 - c) * small.width + r] else pixels[r * small.width + c]
            val i = r * MODEL_W + c
            out[i] = (color shr 16 and 0xff) / 255f
            out[plane + i] = (color shr 8 and 0xff) / 255f
            out[2 * plane + i] = (color and 0xff) / 255f
        }
        return out
    }

    /** The model's output (MODEL_W×MODEL_H, row by row) laid back over the photo: turned back when [turned]. */
    fun grid(output: FloatArray, turned: Boolean): Triple<FloatArray, Int, Int> {
        if (!turned) return Triple(output, MODEL_W, MODEL_H)
        val g = FloatArray(output.size)
        for (r in 0 until MODEL_H) for (c in 0 until MODEL_W) g[(MODEL_W - 1 - c) * MODEL_H + r] = output[r * MODEL_W + c]
        return Triple(g, MODEL_H, MODEL_W)
    }

    @Volatile private var session: OrtSession? = null

    private fun session(context: Context): OrtSession = session ?: synchronized(this) {
        session ?: OrtEnvironment.getEnvironment().createSession(
            context.assets.open("page-gate.onnx").use { it.readBytes() }, OrtSession.SessionOptions()).also { session = it }
    }

    /** The part of the upright [photo] to keep, in its pixels, or null to keep all of it (also when the model fails). */
    fun crop(context: Context, photo: Bitmap): Rect? = try {
        val turned = photo.width > photo.height
        val small = Photos.scaled(photo, if (turned) MODEL_H else MODEL_W, if (turned) MODEL_W else MODEL_H)
        val data = input(small).also { if (small !== photo) small.recycle() }
        val env = OrtEnvironment.getEnvironment()
        val output = OnnxTensor.createTensor(env, FloatBuffer.wrap(data), longArrayOf(1, 3, MODEL_H.toLong(), MODEL_W.toLong())).use { tensor ->
            session(context).run(mapOf("image" to tensor)).use { result ->
                val buffer = (result[0] as OnnxTensor).floatBuffer
                FloatArray(buffer.remaining()).also { buffer.get(it) }
            }
        }
        val (g, w, h) = grid(output, turned)
        plan(g, w, h)?.pixels(photo.width, photo.height)
    } catch (e: Throwable) { // no native library for this CPU, out of memory…: the whole photo is still a fine photo
        Log.w("DeskCamera", "page crop failed: $e")
        null
    }
}
