package cn.littlebear.tutor.homework

import android.content.Context
import android.util.Base64
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The camera 小熊老师 asked for, shown over the web teacher. It counts down and takes the photo by itself, so a child
 * who asked by voice only has to put the paper under it; a tap takes it at once. Prefers the USB desk camera (its
 * photo is cut down to the page), then the tablet's back camera. [onPhoto] gets the photo as base64 JPEG for the
 * teacher; it is never stored. [onCancel] gets what to tell the child, or null for the usual "不拍啦".
 * [inBoard]: the panel covers only the page's whiteboard, and the page itself still shows the bear and what it said.
 */
@Composable fun TeacherCameraPanel(caption: String, modifier: Modifier = Modifier, inBoard: Boolean = false,
                                   onPhoto: (String) -> Unit, onCancel: (String?) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val desk = rememberDeskCamera()
    val external = desk is DeskCameraAvailability.Usb || desk is DeskCameraAvailability.Ready
    val back = remember { BuiltInCameras.backCameraId(context) }
    val source = if (external) desk else back?.let { DeskCameraAvailability.Ready(it) }
    // Long enough to slide the paper under a desk camera; a little longer to aim the tablet's own camera.
    val seconds = if (external) 3 else 5
    var processing by remember { mutableStateOf(false) }

    fun photo(jpeg: ByteArray, turn: Int) {
        if (processing) return
        processing = true
        scope.launch {
            // Cropping and encoding take a moment on a 4K picture: off the main thread.
            val image = withContext(Dispatchers.Default) { TeacherPhotos.prepare(context, jpeg, turn, external) }
            processing = false
            if (image != null) onPhoto(image) else onCancel("这张照片没拍好，再说一次“帮我拍一下”吧。")
        }
    }

    Column(if (inBoard) modifier else modifier.background(Palette.paper).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (!inBoard && caption.isNotBlank()) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            BearView(48.dp)
            Text(caption, fontSize = 20.sp, fontWeight = FontWeight.Bold, color = Palette.ink, modifier = Modifier.weight(1f))
        }
        // In the board: the same rounded corners as the page's whiteboard.
        Box(Modifier.weight(1f).fillMaxWidth().clip(RoundedCornerShape(if (inBoard) 28.dp else 24.dp)).background(Color.Black)) {
            if (source == null) Column(Modifier.align(Alignment.Center).padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("📷", fontSize = 40.sp)
                Text(if (desk is DeskCameraAvailability.Unsupported) "这台平板的系统不让应用用这个 USB 摄像头" else "没有可用的摄像头", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                Text("可以把题念给小熊听。", color = Color.White, fontSize = 16.sp)
            } else CameraFeed(source, Modifier.fillMaxSize(), builtIn = !external,
                failedTitle = if (external) "外接摄像头暂时用不了" else "摄像头暂时用不了",
                failedHint = if (external) "点这里再试一次；还不行就拔下来重新插一下。" else "点这里再试一次，或者把题念给小熊听。",
                onPhoto = ::photo) { camera ->
                var remaining by remember { mutableIntStateOf(0) }
                // Set once the photo is taken (by the countdown or a tap) or the child gave up: the countdown stops.
                var stopped by remember { mutableStateOf(false) }
                LaunchedEffect(camera.running, stopped) {
                    if (!camera.running || stopped) { remaining = 0; return@LaunchedEffect }
                    for (n in seconds downTo 1) { remaining = n; delay(1000); if (stopped) return@LaunchedEffect }
                    remaining = 0
                    stopped = true
                    camera.shoot()
                }
                val shoot = { remaining = 0; stopped = true; camera.shoot() }
                AnimatedContent(remaining, Modifier.align(Alignment.Center), transitionSpec = {
                    scaleIn(tween(250), initialScale = 1.6f) togetherWith fadeOut(tween(150))
                }, label = "countdown") { n ->
                    if (n > 0) Text("$n", color = Color.White, fontSize = 132.sp, fontWeight = FontWeight.Black,
                        style = TextStyle(shadow = Shadow(Color.Black.copy(alpha = 0.5f), blurRadius = 20f)))
                }
                Column(Modifier.fillMaxSize().padding(16.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        CameraLabel(if (external) "外接摄像头" else "把要给小熊看的地方对准摄像头")
                        Spacer(Modifier.weight(1f))
                        camera.turn?.let { TurnButton(it) }
                    }
                    Spacer(Modifier.weight(1f))
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterHorizontally)) {
                        CancelPill { remaining = 0; stopped = true; onCancel(null) }
                        val ready = camera.ready && !processing
                        Box(Modifier.height(60.dp).background(if (ready) Color.White else Color.White.copy(alpha = 0.6f), CircleShape)
                            .clickable(enabled = ready, role = Role.Button, onClick = shoot)
                            .padding(horizontal = 28.dp), contentAlignment = Alignment.Center) {
                            Text(if (camera.busy || processing) "正在拍…" else "📷  现在拍", color = Color.Black, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
            if (source == null) Box(Modifier.align(Alignment.BottomCenter).padding(16.dp)) { CancelPill { onCancel("可以把题念给小熊听。") } }
        }
    }
}

@Composable private fun CancelPill(onClick: () -> Unit) {
    Box(Modifier.height(60.dp).background(Color.Black.copy(alpha = 0.5f), CircleShape).border(2.dp, Color.White.copy(alpha = 0.7f), CircleShape)
        .clickable(role = Role.Button, onClick = onClick).padding(horizontal = 26.dp), contentAlignment = Alignment.Center) {
        Text("不拍了", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
    }
}

object TeacherPhotos {
    /** Enough for the vision model to read a page; the server takes at most about 2.8 MB of JPEG. */
    private const val LONG_SIDE = 2000

    /** Whether the panel would find a camera now: a USB desk camera the app can open, or the tablet's back camera. */
    fun available(context: Context): Boolean = BuiltInCameras.backCameraId(context) != null ||
        DeskCameras.availability(context).let { it is DeskCameraAvailability.Usb || it is DeskCameraAvailability.Ready }

    /** The photo upright, a desk camera's cut down to the page, as base64 JPEG; null when it can't be read. */
    fun prepare(context: Context, jpeg: ByteArray, turn: Int, desk: Boolean): String? = try {
        Photos.page({ jpeg.inputStream() }, LONG_SIDE, turn, crop = if (desk) ({ PageCrop.crop(context, it) }) else null)?.let { page ->
            try { Photos.jpeg(page, 75)?.let { Base64.encodeToString(it, Base64.NO_WRAP) } } finally { page.recycle() }
        }
    } catch (_: Exception) { null }
}
