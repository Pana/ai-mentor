package cn.littlebear.tutor.homework

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/**
 * 小熊老师 on Android: the server's web teacher (`/teacher/`) in a WebView. The page gets this device's credential
 * and the child from [TeacherHost] instead of pairing again, and calls `close()` when the child says goodbye.
 * Like any browser, the WebView only opens the microphone on an HTTPS server: on a plain-HTTP dev server the
 * child types (the teacher still talks). It also needs MODIFY_AUDIO_SETTINGS in the manifest besides RECORD_AUDIO,
 * or it finds no input device.
 *
 * When the teacher asks to see the child's paper, the page calls `takePhoto()` and the app shows its own camera over
 * the page ([TeacherCameraPanel]); the photo goes back through `window.littleBearPhoto` and `photo()`.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable fun TeacherScreen(child: RemoteChild, close: () -> Unit) {
    val context = LocalContext.current
    val state by LocalStore.current.state.collectAsStateWithLifecycle()
    val session = state.session ?: run { LaunchedEffect(Unit) { close() }; return }
    val origin = remember(session.server) { Uri.parse(session.server.trimEnd('/')) }
    var micAsked by remember { mutableStateOf(false) }
    var micGranted by remember { mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { micGranted = it; micAsked = true }
    LaunchedEffect(Unit) { if (!micGranted) permission.launch(Manifest.permission.RECORD_AUDIO) else micAsked = true }
    var webView by remember { mutableStateOf<WebView?>(null) }
    var unreachable by remember { mutableStateOf(false) }
    /** The photo the teacher asked for, while the camera is up. */
    var camera by remember { mutableStateOf<PhotoAsk?>(null) }
    /** Where the page's whiteboard is, for the camera to cover only it; null covers the whole page. */
    var cameraArea by remember { mutableStateOf<CameraArea?>(null) }
    var pageSize by remember { mutableStateOf(IntSize.Zero) }
    val main = remember { Handler(Looper.getMainLooper()) }
    val host = remember(session.token, child.id) {
        TeacherHost(session.token, child.id, camera = { TeacherPhotos.available(context) },
            onClose = { main.post(close) },
            onTakePhoto = { ask -> main.post { camera = ask } },
            onCameraArea = { area -> main.post { cameraArea = area } },
            onCloseCamera = { main.post { camera = null } })
    }
    /** Answers the page's photo request [ask]; the page drops an answer to any request but its latest. */
    fun answer(ask: PhotoAsk, call: String, vararg args: String?) {
        val list = (listOf(ask.request) + args).joinToString(",") { it?.let(org.json.JSONObject::quote) ?: "null" }
        // The page reads the photo inside `taken()`; whatever it didn't take (it failed, or wasn't there) goes now.
        webView?.evaluateJavascript("window.littleBearPhoto && window.littleBearPhoto.$call($list)") { host.photo = null }
            ?: run { host.photo = null }
    }
    BackHandler { camera?.let { ask -> camera = null; host.photo = null; answer(ask, "cancelled", null) } ?: close() }
    if (unreachable) {
        Column(Modifier.fillMaxSize().background(Palette.paper).padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(20.dp, Alignment.CenterVertically)) {
            BearView(120.dp)
            Text("连不上小熊老师", fontSize = 28.sp, fontWeight = FontWeight.Bold, color = Palette.ink)
            Text("请检查网络，或者让家长看看服务器是不是开着。", fontSize = 18.sp, color = Palette.ink2, textAlign = TextAlign.Center)
            Button(onClick = close) { Text("返回", fontSize = 18.sp) }
        }
        return
    }
    DisposableEffect(Unit) { onDispose { host.photo = null; webView?.apply { stopLoading(); loadUrl("about:blank"); destroy() } } }
    if (!micAsked) { Box(Modifier.fillMaxSize().background(Palette.paper)); return } // the page asks for the mic once it loads
    Box(Modifier.fillMaxSize().onSizeChanged { pageSize = it }) {
    AndroidView(modifier = Modifier.fillMaxSize().background(Palette.paper), factory = { ctx ->
        WebView.setWebContentsDebuggingEnabled(cn.littlebear.tutor.BuildConfig.DEBUG) // chrome://inspect on debug builds only
        WebView(ctx).apply {
            // Fill the screen from the start: with the default wrap-content size the page's 100vh comes out as 0.
            layoutParams = android.view.ViewGroup.LayoutParams(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            setBackgroundColor(android.graphics.Color.parseColor("#F5F1E8"))
            webViewClient = object : WebViewClient() {
                // Stay on the family's server: the bridge below must never be reachable from another site.
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = !sameOrigin(request.url, origin)
                // Nothing from another site loads at all, frames included (the page's CSP says the same).
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                    if (request.url.scheme in setOf("http", "https") && !sameOrigin(request.url, origin))
                        WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0)))
                    else null
                // The bridge answers only while the page itself is the family's server's.
                override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                    // A new page knows nothing of an earlier page's photo request.
                    camera = null; cameraArea = null; host.photo = null
                    host.trusted = sameOrigin(url?.let(Uri::parse), origin)
                }
                override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) { host.trusted = sameOrigin(url?.let(Uri::parse), origin) }
                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) unreachable = true // our own message instead of the browser's error page
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    val audio = PermissionRequest.RESOURCE_AUDIO_CAPTURE
                    if (micGranted && sameOrigin(request.origin, origin) && audio in request.resources) request.grant(arrayOf(audio)) else request.deny()
                }
            }
            addJavascriptInterface(host, "LittleBearHost")
            loadUrl("${session.server.trimEnd('/')}/teacher/")
            webView = this
        }
    })
    camera?.let { ask ->
        // Over the whiteboard when the page said where it is and it is big enough to aim with; else the whole page.
        val density = LocalDensity.current
        val board = cameraArea?.takeIf { pageSize.width > 0 }?.let { area ->
            val x = (area.left * pageSize.width).toInt()
            val y = (area.top * pageSize.height).toInt()
            val width = (area.width * pageSize.width).toInt()
            val height = (area.height * pageSize.height).toInt()
            with(density) { if (width.toDp() >= 320.dp && height.toDp() >= 240.dp) IntOffset(x, y) to IntSize(width, height) else null }
        }
        val place = board?.let { (at, size) -> with(density) { Modifier.offset { at }.size(size.width.toDp(), size.height.toDp()) } }
            ?: Modifier.fillMaxSize()
        key(ask) {
            TeacherCameraPanel(ask.caption, place, inBoard = board != null,
                onPhoto = { image -> host.photo = image; camera = null; answer(ask, "taken") },
                onCancel = { notice -> camera = null; host.photo = null; answer(ask, "cancelled", notice) })
        }
    }
    }
}

private fun sameOrigin(url: Uri?, origin: Uri) =
    url != null && url.scheme == origin.scheme && url.host == origin.host && (if (url.port == -1) defaultPort(url.scheme) else url.port) ==
        (if (origin.port == -1) defaultPort(origin.scheme) else origin.port)

private fun defaultPort(scheme: String?) = if (scheme == "https") 443 else 80

/** The page's request for a photo: what the teacher said, and the page's id for this request. */
data class PhotoAsk(val caption: String, val request: String)

/** The page's whiteboard, as fractions of the page: where the camera goes. */
data class CameraArea(val left: Float, val top: Float, val width: Float, val height: Float)

/**
 * What the web teacher may ask the app: this device's credential, the child, to close the screen, and to take the
 * photo the teacher asked for. Called on the WebView's own background thread. Every frame of the WebView sees the
 * bridge, so it answers only while the page is the family's server's ([trusted]) and nothing else may load.
 */
class TeacherHost(private val token: String, private val childId: String, private val camera: () -> Boolean, private val onClose: () -> Unit,
                  private val onTakePhoto: (PhotoAsk) -> Unit, private val onCloseCamera: () -> Unit,
                  private val onCameraArea: (CameraArea) -> Unit) {
    /** Whether the main frame is on the family's server; set by the WebView client as pages start. When it isn't, the camera and any photo go. */
    @Volatile var trusted = false
        set(value) {
            field = value
            if (!value) { photo = null; onCloseCamera() }
        }
    /** The photo just taken (base64 JPEG), until the page reads it. */
    @Volatile var photo: String? = null
    @JavascriptInterface fun token(): String = if (trusted) token else ""
    @JavascriptInterface fun childId(): String = if (trusted) childId else ""
    @JavascriptInterface fun close() { if (trusted) onClose() }
    @JavascriptInterface fun canPhoto(): Boolean = trusted && camera()
    @JavascriptInterface fun takePhoto(caption: String?, request: String?) {
        if (!trusted) return
        photo = null
        onTakePhoto(PhotoAsk(caption.orEmpty().take(200), request.orEmpty().take(40)))
    }
    @JavascriptInterface fun closeCamera() { if (trusted) onCloseCamera() }
    /** Where the whiteboard is, as fractions of the page; sent before `takePhoto` and whenever the layout changes. */
    @JavascriptInterface fun cameraArea(left: Double, top: Double, width: Double, height: Double) {
        if (!trusted) return
        val parts = listOf(left, top, width, height)
        if (parts.any { !it.isFinite() } || left < 0 || top < 0 || width <= 0 || height <= 0 || left + width > 1.01 || top + height > 1.01) return
        onCameraArea(CameraArea(left.toFloat(), top.toFloat(), width.toFloat(), height.toFloat()))
    }
    /** The photo, once: the page asks for it after `littleBearPhoto.taken()`. */
    @JavascriptInterface fun photo(): String? = if (trusted) photo.also { photo = null } else null
}
