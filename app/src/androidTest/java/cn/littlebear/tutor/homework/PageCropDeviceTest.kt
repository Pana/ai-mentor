package cn.littlebear.tutor.homework

import android.graphics.BitmapFactory
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * The page model on a real desk-camera photo, on a real tablet (ONNX Runtime has no JVM build for unit tests). The
 * photo is not in the repository: copy a 3840×2160 desk-camera JPEG into the app's files as desk-page-test.jpg first:
 * `adb shell "run-as cn.littlebear.tutor sh -c 'cat > files/desk-page-test.jpg'" < photo.jpg`. Skipped without it.
 */
@RunWith(AndroidJUnit4::class)
class PageCropDeviceTest {
    @Test fun cropsARealDeskPhoto() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val file = File(context.filesDir, "desk-page-test.jpg")
        assumeTrue("no test photo", file.exists())
        val photo = BitmapFactory.decodeFile(file.path)
        val started = System.nanoTime()
        val box = PageCrop.crop(context, photo)
        val ms = (System.nanoTime() - started) / 1_000_000
        Log.i("PageCropDeviceTest", "box=$box of ${photo.width}x${photo.height} in $ms ms")
        assertNotNull(box)
        // The open textbook in the test photo: the desk on the left and right is cut away, all of the book kept.
        assertTrue("$box", box!!.left in 100..300 && box.right in 3150..3400)
        val prepared = Photos.prepare(maxSide = Photos.DESK_SIDE, crop = { PageCrop.crop(context, it) }) { file.inputStream() }
        assertNotNull(prepared)
        File(context.filesDir, "desk-page-test-out.jpg").writeBytes(prepared!!.data)
    }
}
