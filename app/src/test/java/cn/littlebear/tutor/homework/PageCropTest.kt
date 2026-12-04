package cn.littlebear.tutor.homework

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Rect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayOutputStream

@RunWith(RobolectricTestRunner::class)
class PageCropTest {
    /** A [w]×[h] grid with page probability 0.9 inside each block (x0, y0, x1, y1, ends exclusive) and 0.1 elsewhere. */
    private fun grid(w: Int, h: Int, vararg blocks: IntArray) = FloatArray(w * h) { i ->
        val x = i % w; val y = i / w
        if (blocks.any { (x0, y0, x1, y1) -> x in x0 until x1 && y in y0 until y1 }) 0.9f else 0.1f
    }

    @Test fun boxesThePageWithAMargin() {
        // A page in the middle that runs off the bottom of the photo, as an open book does under the desk camera.
        val box = PageCrop.plan(grid(20, 10, intArrayOf(5, 2, 15, 10)), 20, 10)!!
        assertEquals((5 - 1.4) / 20, box.left, 1e-9); assertEquals((15 + 1.4) / 20, box.right, 1e-9)
        assertEquals((2 - 1.32) / 10, box.top, 1e-9); assertEquals(1.0, box.bottom, 1e-9)
        assertEquals(Rect(691, 146, 3149, 2160), box.pixels(3840, 2160))
    }

    @Test fun keepsBothPagesOfAnOpenBook() {
        // The fold came out as not-page, so the two pages are separate patches; a stray speck is not page.
        val box = PageCrop.plan(grid(20, 10, intArrayOf(3, 2, 9, 8), intArrayOf(10, 2, 16, 8), intArrayOf(18, 0, 19, 1)), 20, 10)!!
        assertEquals((3 - (0.04 * 13 + 1)) / 20, box.left, 1e-9); assertEquals((16 + 0.04 * 13 + 1) / 20, box.right, 1e-9)
    }

    @Test fun keepsTheWholePhotoWhenUnsure() {
        assertNull("nothing found", PageCrop.plan(grid(20, 10), 20, 10))
        assertNull("too small to be the page", PageCrop.plan(grid(20, 10, intArrayOf(8, 4, 11, 7)), 20, 10))
        assertNull("fills the frame", PageCrop.plan(grid(20, 10, intArrayOf(1, 0, 20, 10)), 20, 10))
        assertNull("touches three sides", PageCrop.plan(grid(20, 10, intArrayOf(0, 0, 20, 6)), 20, 10))
        assertNull("a cut that keeps almost everything", PageCrop.plan(grid(20, 10, intArrayOf(1, 1, 19, 9)), 20, 10))
    }

    @Test fun turnsALandscapePhotoForTheModelAndBack() {
        val w = PageCrop.MODEL_W; val h = PageCrop.MODEL_H
        val photo = Bitmap.createBitmap(h, w, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.BLACK); setPixel(10, 20, Color.RED) }
        val input = PageCrop.input(photo)
        // Turned clockwise: photo (x 10, y 20) is model row 10, column w - 1 - 20.
        assertEquals(1f, input[10 * w + (w - 1 - 20)], 0f)
        assertEquals(1, input.count { it > 0 })
        val output = FloatArray(w * h).also { it[10 * w + (w - 1 - 20)] = 1f }
        val (g, gw, gh) = PageCrop.grid(output, turned = true)
        assertEquals(h, gw); assertEquals(w, gh)
        assertEquals(1f, g[20 * gw + 10], 0f)
        val portrait = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.BLACK); setPixel(10, 20, Color.BLUE) }
        assertEquals(1f, PageCrop.input(portrait)[2 * w * h + 20 * w + 10], 0f)
        assertEquals(output, PageCrop.grid(output, turned = false).first)
    }

    @Test fun preparesOnlyTheCroppedPart() {
        val jpeg = ByteArrayOutputStream().also { Bitmap.createBitmap(400, 300, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
        var seen: Pair<Int, Int>? = null
        val photo = Photos.prepare(turn = 90, maxSide = 2400, crop = { seen = it.width to it.height; Rect(50, 100, 250, 300) }) { jpeg.inputStream() }
        assertEquals("the crop sees the upright photo", 300 to 400, seen)
        val page = BitmapFactory.decodeByteArray(photo!!.data, 0, photo.data.size)
        assertEquals(200, page.width); assertEquals(200, page.height)
        // A box outside the photo is ignored rather than failing the photo.
        val whole = Photos.prepare(maxSide = 2400, crop = { Rect(0, 0, 900, 900) }) { jpeg.inputStream() }
        assertNotNull(whole); assertEquals(400, BitmapFactory.decodeByteArray(whole!!.data, 0, whole.data.size).width)
    }
}
