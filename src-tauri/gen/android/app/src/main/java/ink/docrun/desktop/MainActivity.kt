package ink.docrun.desktop

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.text.TextUtils
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : TauriActivity() {
  companion object {
    private const val PREFS_NAME = "docrun_system_bars"
    private const val KEY_BG = "bar_bg"
    private const val KEY_LIGHT = "bar_light"
    private val DEFAULT_BG: String
      get() = if (BuildConfig.EINK_EDITION) "#ffffff" else "#f4f7fb"

    private const val SNAPSHOT_JS = """
      (function() {
        try {
          var text = (document.body && document.body.innerText) ? document.body.innerText : "";
          var html = (document.documentElement && document.documentElement.outerHTML) ? document.documentElement.outerHTML : "";
          return JSON.stringify({
            url: location.href || "",
            title: document.title || "",
            text: text.slice(0, 6000),
            html: html
          });
        } catch (e) {
          return JSON.stringify({ url: location.href || "", title: "", text: "", html: "" });
        }
      })();
    """
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private var mainWebView: WebView? = null
  private var readerOverlay: LinearLayout? = null
  private var readerToolbar: LinearLayout? = null
  private var readerBackBtn: TextView? = null
  private var readerRefreshBtn: TextView? = null
  private var readerExternalBtn: TextView? = null
  private var readerTitleView: TextView? = null
  private var readerExtractBtn: TextView? = null
  private var readerWebView: WebView? = null

  private var currentBarBgHex: String = DEFAULT_BG
  private var currentBarLight: Boolean = true
  private var immersiveFullscreen: Boolean = false

  private var pendingFetchId: String? = null
  private var pendingFetchUrl: String? = null
  private var pendingSettleRunnable: Runnable? = null
  private var pendingTimeoutRunnable: Runnable? = null
  private var pendingIncomingIntent: JSONObject? = null
  private var baiduOAuthMode: Boolean = false
  private var baiduOAuthCaptured: Boolean = false
  @Volatile
  private var volumePagingEnabled: Boolean = BuildConfig.EINK_EDITION

  // Native camera / photo picker / attachment picker / QR scanner state
  private var pendingMediaRequestId: String? = null
  private var pendingCameraFile: File? = null
  private var pendingQrRequestId: String? = null

  private val qrScanLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult()
  ) { result ->
    val reqId = pendingQrRequestId
    pendingQrRequestId = null
    if (reqId == null) return@registerForActivityResult
    when (result.resultCode) {
      RESULT_OK -> {
        val contents = result.data?.getStringExtra(QrScanActivity.EXTRA_QR_TEXT)?.trim()
        if (contents.isNullOrEmpty()) {
          dispatchMediaResult(
            reqId,
            JSONObject().apply {
              put("ok", false)
              put("cancelled", true)
            }
          )
        } else {
          dispatchMediaResult(
            reqId,
            JSONObject().apply {
              put("ok", true)
              put("text", contents)
            }
          )
        }
      }
      QrScanActivity.RESULT_ERROR -> {
        val err = result.data?.getStringExtra(QrScanActivity.EXTRA_QR_ERROR)
          ?: "相机初始化失败，请改用 6 位配对码连接"
        dispatchMediaResult(
          reqId,
          JSONObject().apply {
            put("ok", false)
            put("cancelled", false)
            put("error", err)
          }
        )
      }
      else -> {
        dispatchMediaResult(
          reqId,
          JSONObject().apply {
            put("ok", false)
            put("cancelled", true)
          }
        )
      }
    }
  }

  private val qrCameraPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission()
  ) { granted ->
    val reqId = pendingQrRequestId
    if (reqId == null) return@registerForActivityResult
    if (granted) {
      launchQrScanner(reqId)
    } else {
      pendingQrRequestId = null
      dispatchMediaResult(
        reqId,
        JSONObject().apply {
          put("ok", false)
          put("cancelled", false)
          put("error", "未授予相机权限，请在系统设置中允许 DocRun 使用相机（或改用 6 位配对码）")
        }
      )
    }
  }

  private val cameraPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission()
  ) { granted ->
    val reqId = pendingMediaRequestId
    if (reqId == null) return@registerForActivityResult
    if (granted) {
      launchSystemCamera(reqId)
    } else {
      pendingMediaRequestId = null
      dispatchMediaResult(
        reqId,
        JSONObject().apply {
          put("ok", false)
          put("cancelled", false)
          put("error", "未授予相机权限，请在系统设置中允许 DocRun 使用相机")
        }
      )
    }
  }

  private val takePictureLauncher = registerForActivityResult(
    ActivityResultContracts.TakePicture()
  ) { success ->
    val reqId = pendingMediaRequestId
    val captured = pendingCameraFile
    pendingMediaRequestId = null
    pendingCameraFile = null
    if (reqId == null) return@registerForActivityResult

    if (!success || captured == null || !captured.exists() || captured.length() <= 0L) {
      captured?.delete()
      dispatchMediaResult(
        reqId,
        JSONObject().apply {
          put("ok", false)
          put("cancelled", true)
        }
      )
      return@registerForActivityResult
    }

    Thread {
      try {
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
        val item = processCapturedImageFile(captured, "照片-$stamp.jpg")
        captured.delete()
        if (item == null) {
          dispatchMediaResult(
            reqId,
            JSONObject().apply {
              put("ok", false)
              put("cancelled", false)
              put("error", "处理拍摄照片失败")
            }
          )
        } else {
          dispatchMediaResult(
            reqId,
            JSONObject().apply {
              put("ok", true)
              put("item", item)
            }
          )
        }
      } catch (e: Throwable) {
        captured.delete()
        dispatchMediaResult(
          reqId,
          JSONObject().apply {
            put("ok", false)
            put("cancelled", false)
            put("error", "处理拍摄照片异常: ${e.message ?: "unknown"}")
          }
        )
      }
    }.start()
  }

  private val pickPhotosLauncher = registerForActivityResult(
    ActivityResultContracts.PickMultipleVisualMedia(10)
  ) { uris ->
    val reqId = pendingMediaRequestId
    pendingMediaRequestId = null
    if (reqId == null) return@registerForActivityResult
    if (uris.isNullOrEmpty()) {
      dispatchMediaResult(
        reqId,
        JSONObject().apply {
          put("ok", false)
          put("cancelled", true)
        }
      )
      return@registerForActivityResult
    }

    Thread {
      val items = JSONArray()
      for (uri in uris) {
        val item = processImageUriForAttachment(uri)
        if (item != null) items.put(item)
      }
      dispatchMediaResult(
        reqId,
        JSONObject().apply {
          put("ok", items.length() > 0)
          put("cancelled", false)
          put("items", items)
          if (items.length() == 0) {
            put("error", "未能读取所选图片")
          }
        }
      )
    }.start()
  }

  private val pickFilesLauncher = registerForActivityResult(
    ActivityResultContracts.OpenMultipleDocuments()
  ) { uris ->
    val reqId = pendingMediaRequestId
    pendingMediaRequestId = null
    if (reqId == null) return@registerForActivityResult
    if (uris.isNullOrEmpty()) {
      dispatchMediaResult(
        reqId,
        JSONObject().apply {
          put("ok", false)
          put("cancelled", true)
        }
      )
      return@registerForActivityResult
    }

    Thread {
      val items = JSONArray()
      for (uri in uris) {
        val fileName = queryDisplayName(uri)
        val mime = contentResolver.getType(uri) ?: "application/octet-stream"
        if (isImageMimeOrName(fileName, mime)) {
          val imgItem = processImageUriForAttachment(uri)
          if (imgItem != null) {
            items.put(imgItem)
            continue
          }
        }
        val copied = copyUriToAttachmentCache(uri, fileName)
        if (copied != null) {
          val (cacheFile, sizeBytes) = copied
          items.put(
            JSONObject().apply {
              put("fileName", fileName)
              put("mimeType", mime)
              put("isImage", false)
              put("cachePath", cacheFile.absolutePath)
              put("sizeBytes", sizeBytes)
            }
          )
        }
      }
      dispatchMediaResult(
        reqId,
        JSONObject().apply {
          put("ok", items.length() > 0)
          put("cancelled", false)
          put("items", items)
          if (items.length() == 0) {
            put("error", "未能读取所选附件（文件可能过大或无权限读取）")
          }
        }
      )
    }.start()
  }

  private val overlayBackCallback = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() {
      val wv = readerWebView
      if (wv != null && wv.canGoBack()) {
        wv.goBack()
      } else {
        hideReaderOverlay()
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    if (BuildConfig.EINK_EDITION) {
      window.setWindowAnimations(0)
    }

    onBackPressedDispatcher.addCallback(this, overlayBackCallback)

    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val savedBg = prefs.getString(KEY_BG, DEFAULT_BG) ?: DEFAULT_BG
    val savedLight = prefs.getBoolean(KEY_LIGHT, true)
    applySystemBarStyle(savedBg, savedLight)

    val rootView = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, windowInsets ->
      val insets = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
      if (!windowInsets.isVisible(WindowInsetsCompat.Type.ime())) {
        mainWebView?.post {
          mainWebView?.scrollTo(0, 0)
          mainWebView?.evaluateJavascript("window.scrollTo(0, 0);", null)
        }
      }
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(rootView)

    handleIncomingIntent(intent, pushIfReady = false)
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && immersiveFullscreen) {
      applyImmersiveFullscreen(true)
    }
  }

  private fun applyImmersiveFullscreen(enabled: Boolean) {
    immersiveFullscreen = enabled
    try {
      val controller = WindowInsetsControllerCompat(window, window.decorView)
      if (enabled) {
        controller.systemBarsBehavior =
          WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
        )
      } else {
        controller.show(WindowInsetsCompat.Type.systemBars())
        applySystemBarStyle(currentBarBgHex, currentBarLight)
      }
      findViewById<View>(android.R.id.content)?.let { ViewCompat.requestApplyInsets(it) }
    } catch (_: Throwable) {
      // Ignore on unsupported devices
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handleIncomingIntent(intent, pushIfReady = true)
  }

  private fun queryDisplayName(uri: Uri): String {
    try {
      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (idx >= 0) {
            val name = cursor.getString(idx)
            if (!name.isNullOrBlank()) return name
          }
        }
      }
    } catch (_: Throwable) {
      // Fall back to URI last segment
    }
    return uri.lastPathSegment?.substringAfterLast('/')?.ifBlank { "imported.md" } ?: "imported.md"
  }

  private fun readUriText(uri: Uri, maxBytes: Int = 8 * 1024 * 1024): String? {
    return try {
      val out = ByteArrayOutputStream()
      contentResolver.openInputStream(uri)?.use { input ->
        val buf = ByteArray(16 * 1024)
        var total = 0
        while (true) {
          val n = input.read(buf)
          if (n <= 0) break
          val toWrite = minOf(n, maxBytes - total)
          if (toWrite > 0) {
            out.write(buf, 0, toWrite)
            total += toWrite
          }
          if (total >= maxBytes) break
        }
      } ?: return null
      val bytes = out.toByteArray()
      // Strip UTF-8 BOM if present
      val start = if (bytes.size >= 3 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()) 3 else 0
      val slice = if (start > 0) bytes.copyOfRange(start, bytes.size) else bytes
      try {
        val decoder = StandardCharsets.UTF_8.newDecoder()
          .onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT)
        decoder.decode(ByteBuffer.wrap(slice)).toString()
      } catch (_: Throwable) {
        try {
          String(slice, Charset.forName("GB18030"))
        } catch (_: Throwable) {
          String(slice, StandardCharsets.UTF_8)
        }
      }
    } catch (_: Throwable) {
      null
    }
  }

  private fun extractFirstUrl(text: String): String? {
    val match = Regex("https?://[^\\s<>\"'\\u4e00-\\u9fff]+", RegexOption.IGNORE_CASE).find(text)
    return match?.value?.trimEnd('.', ',', ';', ')', ']', '>', '。', '，', '！', '？')
  }

  private fun isEbookFile(fileName: String, mimeType: String?): Boolean {
    val lower = fileName.lowercase()
    if (lower.endsWith(".epub") || lower.endsWith(".azw3") || lower.endsWith(".mobi") || lower.endsWith(".kf8") || lower.endsWith(".azw") || lower.endsWith(".cbz") || lower.endsWith(".pdf")) {
      return true
    }
    val mime = mimeType?.lowercase() ?: ""
    return mime.contains("epub") || mime.contains("mobipocket") || mime.contains("amazon.ebook") || mime.contains("mobi8") || mime.contains("comicbook") || mime == "application/pdf"
  }

  private fun isImageMimeOrName(fileName: String, mimeType: String?): Boolean {
    val mime = mimeType?.lowercase() ?: ""
    if (mime.startsWith("image/")) return true
    val lower = fileName.lowercase()
    return lower.endsWith(".jpg") ||
      lower.endsWith(".jpeg") ||
      lower.endsWith(".png") ||
      lower.endsWith(".webp") ||
      lower.endsWith(".gif") ||
      lower.endsWith(".bmp") ||
      lower.endsWith(".heic") ||
      lower.endsWith(".heif")
  }

  private fun dispatchMediaResult(requestId: String, payload: JSONObject) {
    runOnUiThread {
      dispatchJsCallback("__docrunResolveAndroidMedia", requestId, payload)
    }
  }

  private fun hasCameraHardware(): Boolean {
    return try {
      packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) ||
        packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA)
    } catch (_: Throwable) {
      false
    }
  }

  private fun launchQrScanner(requestId: String) {
    try {
      qrScanLauncher.launch(Intent(this, QrScanActivity::class.java))
    } catch (e: Throwable) {
      pendingQrRequestId = null
      dispatchMediaResult(
        requestId,
        JSONObject().apply {
          put("ok", false)
          put("cancelled", false)
          put("error", "无法启动原生扫码器: ${e.message ?: "unknown"}")
        }
      )
    }
  }

  private fun launchSystemCamera(requestId: String) {
    try {
      val dir = File(cacheDir, "camera")
      if (!dir.exists()) dir.mkdirs()
      val photoFile = File(dir, "raw_${System.currentTimeMillis()}.jpg")
      val uri = FileProvider.getUriForFile(
        this,
        "${BuildConfig.APPLICATION_ID}.fileprovider",
        photoFile
      )
      pendingCameraFile = photoFile
      takePictureLauncher.launch(uri)
    } catch (e: Throwable) {
      pendingMediaRequestId = null
      pendingCameraFile = null
      dispatchMediaResult(
        requestId,
        JSONObject().apply {
          put("ok", false)
          put("cancelled", false)
          put("error", "无法启动系统相机: ${e.message ?: "unknown"}")
        }
      )
    }
  }

  /**
   * Pure-Kotlin JPEG EXIF Orientation reader (IFD0 tag 0x0112) so we never depend on extra
   * external AARs while reliably correcting portrait camera rotation across Android API 24-36.
   */
  private fun readJpegExifOrientation(file: File): Int {
    return try {
      val maxHead = minOf(file.length(), 256L * 1024L).toInt()
      if (maxHead < 12) return 1
      val data = ByteArray(maxHead)
      FileInputStream(file).use { input ->
        var offset = 0
        while (offset < maxHead) {
          val n = input.read(data, offset, maxHead - offset)
          if (n <= 0) break
          offset += n
        }
      }
      if ((data[0].toInt() and 0xFF) != 0xFF || (data[1].toInt() and 0xFF) != 0xD8) {
        return 1
      }
      var pos = 2
      while (pos + 4 < data.size) {
        if ((data[pos].toInt() and 0xFF) != 0xFF) break
        while (pos < data.size && (data[pos].toInt() and 0xFF) == 0xFF) pos++
        if (pos >= data.size) break
        val marker = data[pos].toInt() and 0xFF
        pos++
        if (marker == 0xDA || marker == 0xD9) break
        if (pos + 2 > data.size) break
        val segLen = ((data[pos].toInt() and 0xFF) shl 8) or (data[pos + 1].toInt() and 0xFF)
        if (segLen < 2 || pos + segLen > data.size) break
        if (marker == 0xE1 && segLen >= 16) {
          val start = pos + 2
          if (
            data[start] == 'E'.code.toByte() &&
            data[start + 1] == 'x'.code.toByte() &&
            data[start + 2] == 'i'.code.toByte() &&
            data[start + 3] == 'f'.code.toByte() &&
            data[start + 4].toInt() == 0 &&
            data[start + 5].toInt() == 0
          ) {
            val tiff = start + 6
            val littleEndian = data[tiff] == 'I'.code.toByte() && data[tiff + 1] == 'I'.code.toByte()
            val bigEndian = data[tiff] == 'M'.code.toByte() && data[tiff + 1] == 'M'.code.toByte()
            if (!littleEndian && !bigEndian) return 1
            fun u16(idx: Int): Int {
              if (idx < 0 || idx + 1 >= data.size) return 0
              val b0 = data[idx].toInt() and 0xFF
              val b1 = data[idx + 1].toInt() and 0xFF
              return if (littleEndian) (b1 shl 8) or b0 else (b0 shl 8) or b1
            }
            fun u32(idx: Int): Int {
              if (idx < 0 || idx + 3 >= data.size) return 0
              val b0 = data[idx].toInt() and 0xFF
              val b1 = data[idx + 1].toInt() and 0xFF
              val b2 = data[idx + 2].toInt() and 0xFF
              val b3 = data[idx + 3].toInt() and 0xFF
              return if (littleEndian) {
                (b3 shl 24) or (b2 shl 16) or (b1 shl 8) or b0
              } else {
                (b0 shl 24) or (b1 shl 16) or (b2 shl 8) or b3
              }
            }
            val ifdOffset = u32(tiff + 4)
            val ifdStart = tiff + ifdOffset
            if (ifdStart < tiff || ifdStart + 2 > data.size) return 1
            val entries = u16(ifdStart)
            for (i in 0 until entries) {
              val entry = ifdStart + 2 + i * 12
              if (entry + 12 > data.size) break
              val tag = u16(entry)
              if (tag == 0x0112) {
                val orientation = u16(entry + 8)
                return if (orientation in 1..8) orientation else 1
              }
            }
          }
        }
        pos += segLen
      }
      1
    } catch (_: Throwable) {
      1
    }
  }

  private fun applyExifOrientation(bitmap: Bitmap, orientation: Int): Bitmap {
    if (orientation <= 1) return bitmap
    val matrix = Matrix()
    when (orientation) {
      2 -> matrix.setScale(-1f, 1f)
      3 -> matrix.setRotate(180f)
      4 -> {
        matrix.setRotate(180f)
        matrix.postScale(-1f, 1f)
      }
      5 -> {
        matrix.setRotate(90f)
        matrix.postScale(-1f, 1f)
      }
      6 -> matrix.setRotate(90f)
      7 -> {
        matrix.setRotate(-90f)
        matrix.postScale(-1f, 1f)
      }
      8 -> matrix.setRotate(-90f)
      else -> return bitmap
    }
    return try {
      val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
      if (rotated != bitmap) bitmap.recycle()
      rotated
    } catch (_: Throwable) {
      bitmap
    }
  }

  private fun decodeDownsampledBitmap(file: File, maxEdge: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.absolutePath, bounds)
    val rawW = bounds.outWidth
    val rawH = bounds.outHeight
    if (rawW <= 0 || rawH <= 0) return null
    var sample = 1
    while (maxOf(rawW / sample, rawH / sample) > maxEdge * 2) {
      sample *= 2
    }
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    return BitmapFactory.decodeFile(file.absolutePath, opts)
  }

  private fun scaleDownBitmap(src: Bitmap, maxEdge: Int): Bitmap {
    val w = src.width
    val h = src.height
    val longest = maxOf(w, h)
    if (longest <= maxEdge) return src
    val ratio = maxEdge.toFloat() / longest.toFloat()
    val nw = maxOf(1, (w * ratio).toInt())
    val nh = maxOf(1, (h * ratio).toInt())
    return Bitmap.createScaledBitmap(src, nw, nh, true)
  }

  private fun processCapturedImageFile(rawFile: File, displayName: String): JSONObject? {
    val outDir = File(cacheDir, "media_ready")
    if (!outDir.exists()) outDir.mkdirs()
    val ts = System.currentTimeMillis()
    val orientation = readJpegExifOrientation(rawFile)

    // 1) Prepare upright original copy (capped at 4096px max edge for safe OOM-free decode when EXIF rotation needed)
    val origFile = File(outDir, "orig_$ts.jpg")
    var origW = 0
    var origH = 0
    if (orientation > 1) {
      val fullDecoded = decodeDownsampledBitmap(rawFile, 4096)
      if (fullDecoded != null) {
        val uprightOrig = applyExifOrientation(fullDecoded, orientation)
        origW = uprightOrig.width
        origH = uprightOrig.height
        FileOutputStream(origFile).use { fos ->
          uprightOrig.compress(Bitmap.CompressFormat.JPEG, 94, fos)
        }
        uprightOrig.recycle()
      } else {
        rawFile.copyTo(origFile, overwrite = true)
      }
    } else {
      rawFile.copyTo(origFile, overwrite = true)
      val b = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(origFile.absolutePath, b)
      origW = b.outWidth
      origH = b.outHeight
    }

    // 2) Prepare standard compressed version (max edge 2048px, JPEG quality 82)
    val stdDecoded = decodeDownsampledBitmap(rawFile, 2048) ?: return null
    val uprightStd = applyExifOrientation(stdDecoded, orientation)
    val scaledStd = scaleDownBitmap(uprightStd, 2048)
    if (scaledStd != uprightStd) uprightStd.recycle()

    val stdFile = File(outDir, "std_$ts.jpg")
    FileOutputStream(stdFile).use { fos ->
      scaledStd.compress(Bitmap.CompressFormat.JPEG, 82, fos)
    }
    val stdW = scaledStd.width
    val stdH = scaledStd.height

    // 3) Lightweight preview data URL (max 960px, JPEG 76) for instant confirmation UI
    val previewBmp = scaleDownBitmap(scaledStd, 960)
    val previewBytes = ByteArrayOutputStream().use { baos ->
      previewBmp.compress(Bitmap.CompressFormat.JPEG, 76, baos)
      baos.toByteArray()
    }
    if (previewBmp != scaledStd) previewBmp.recycle()
    scaledStd.recycle()

    val previewDataUrl = "data:image/jpeg;base64," + Base64.encodeToString(previewBytes, Base64.NO_WRAP)
    val finalName = if (displayName.lowercase().endsWith(".jpg") || displayName.lowercase().endsWith(".jpeg")) {
      displayName
    } else {
      val stem = displayName.substringBeforeLast('.').ifBlank { "photo-$ts" }
      "$stem.jpg"
    }

    return JSONObject().apply {
      put("fileName", finalName)
      put("mimeType", "image/jpeg")
      put("isImage", true)
      put("origCachePath", origFile.absolutePath)
      put("origSizeBytes", origFile.length())
      put("origWidth", origW)
      put("origHeight", origH)
      put("stdCachePath", stdFile.absolutePath)
      put("stdSizeBytes", stdFile.length())
      put("stdWidth", stdW)
      put("stdHeight", stdH)
      put("cachePath", stdFile.absolutePath)
      put("sizeBytes", stdFile.length())
      put("previewDataUrl", previewDataUrl)
    }
  }

  private fun copyUriToAttachmentCache(
    uri: Uri,
    fileName: String,
    maxBytes: Long = 200L * 1024L * 1024L
  ): Pair<File, Long>? {
    return try {
      val dir = File(cacheDir, "picked_attachments")
      if (!dir.exists()) dir.mkdirs()
      val safe = fileName.replace(Regex("[/\\\\:*?\"<>|]"), "_").ifBlank { "attachment" }
      val dest = File(dir, "${System.currentTimeMillis()}_$safe")
      var total = 0L
      contentResolver.openInputStream(uri)?.use { input ->
        FileOutputStream(dest).use { output ->
          val buf = ByteArray(32 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            total += n
            if (total > maxBytes) {
              dest.delete()
              return null
            }
            output.write(buf, 0, n)
          }
        }
      } ?: return null
      Pair(dest, total)
    } catch (_: Throwable) {
      null
    }
  }

  private fun processImageUriForAttachment(uri: Uri): JSONObject? {
    val fileName = queryDisplayName(uri)
    val mime = contentResolver.getType(uri)?.lowercase() ?: ""
    val lower = fileName.lowercase()
    val copied = copyUriToAttachmentCache(uri, fileName, 80L * 1024L * 1024L) ?: return null
    val (tempFile, rawSize) = copied

    // Keep animated GIFs / SVGs untouched so animation/vector fidelity is preserved
    if (mime == "image/gif" || lower.endsWith(".gif") || mime == "image/svg+xml" || lower.endsWith(".svg")) {
      return JSONObject().apply {
        put("fileName", fileName)
        put("mimeType", if (mime.isNotBlank()) mime else "image/gif")
        put("isImage", true)
        put("origCachePath", tempFile.absolutePath)
        put("origSizeBytes", rawSize)
        put("stdCachePath", tempFile.absolutePath)
        put("stdSizeBytes", rawSize)
        put("cachePath", tempFile.absolutePath)
        put("sizeBytes", rawSize)
      }
    }

    val processed = processCapturedImageFile(tempFile, fileName)
    tempFile.delete()
    return processed
  }

  private fun resolveFileProviderUri(file: File): Uri {
    val authority = "${BuildConfig.APPLICATION_ID}.fileprovider"
    return try {
      FileProvider.getUriForFile(this, authority, file)
    } catch (_: IllegalArgumentException) {
      val dir = File(cacheDir, "shared_attachments")
      if (!dir.exists()) dir.mkdirs()
      val safeName = file.name.replace(Regex("[/\\\\:*?\"<>|]"), "_").ifBlank { "attachment" }
      val copy = File(dir, safeName)
      file.copyTo(copy, overwrite = true)
      FileProvider.getUriForFile(this, authority, copy)
    }
  }

  private fun copyUriToEbookCache(uri: Uri, fileName: String, maxBytes: Long = 100L * 1024L * 1024L): String? {
    return try {
      val dir = File(cacheDir, "incoming_ebooks")
      if (!dir.exists()) dir.mkdirs()
      val safe = fileName.replace(Regex("[/\\\\:*?\"<>|]"), "_").ifBlank { "book.epub" }
      val dest = File(dir, "${System.currentTimeMillis()}_$safe")
      var total = 0L
      contentResolver.openInputStream(uri)?.use { input ->
        FileOutputStream(dest).use { output ->
          val buf = ByteArray(32 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            total += n
            if (total > maxBytes) {
              dest.delete()
              return null
            }
            output.write(buf, 0, n)
          }
        }
      } ?: return null
      dest.absolutePath
    } catch (_: Throwable) {
      null
    }
  }

  private fun parseIncomingIntent(intent: Intent?): JSONObject? {
    if (intent == null) return null
    val action = intent.action ?: return null

    if (action == Intent.ACTION_VIEW) {
      val uri = intent.data ?: return null
      val scheme = uri.scheme?.lowercase() ?: ""
      if (scheme == "docrun" && uri.host?.lowercase() == "oauth") {
        val rawUrl = uri.toString()
        runOnUiThread {
          dispatchJsCallback("__docrunBaiduOAuth", null, JSONObject().apply { put("url", rawUrl) })
        }
        return null
      }
      if (scheme == "docrun" && uri.host?.lowercase() == "pair") {
        return JSONObject().apply {
          put("type", "remote_pair")
          put("url", uri.toString())
        }
      }
      if (scheme == "http" || scheme == "https") {
        return JSONObject().apply {
          put("type", "open_url")
          put("url", uri.toString())
          put("title", "")
        }
      }
      if (scheme == "content" || scheme == "file") {
        val fileName = queryDisplayName(uri)
        val mime = intent.type ?: contentResolver.getType(uri)
        if (isEbookFile(fileName, mime)) {
          val cachePath = copyUriToEbookCache(uri, fileName) ?: return null
          return JSONObject().apply {
            put("type", "open_ebook")
            put("fileName", fileName)
            put("cachePath", cachePath)
          }
        }
        val content = readUriText(uri) ?: return null
        return JSONObject().apply {
          put("type", "open_file")
          put("fileName", fileName)
          put("content", content)
        }
      }
    }

    if (action == Intent.ACTION_SEND_MULTIPLE) {
      @Suppress("DEPRECATION")
      val uris: ArrayList<Uri>? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
      }
      if (!uris.isNullOrEmpty()) {
        val items = JSONArray()
        for (u in uris.take(12)) {
          val imgItem = processImageUriForAttachment(u)
          if (imgItem != null) items.put(imgItem)
        }
        if (items.length() > 0) {
          return JSONObject().apply {
            put("type", "share_images")
            put("items", items)
          }
        }
      }
    }

    if (action == Intent.ACTION_SEND) {
      @Suppress("DEPRECATION")
      val streamUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
      }
      if (streamUri != null) {
        val fileName = queryDisplayName(streamUri)
        val mime = intent.type ?: contentResolver.getType(streamUri)
        if (isImageMimeOrName(fileName, mime)) {
          val imgItem = processImageUriForAttachment(streamUri)
          if (imgItem != null) {
            return JSONObject().apply {
              put("type", "share_images")
              put("items", JSONArray().apply { put(imgItem) })
            }
          }
        }
        if (isEbookFile(fileName, mime)) {
          val cachePath = copyUriToEbookCache(streamUri, fileName)
          if (cachePath != null) {
            return JSONObject().apply {
              put("type", "open_ebook")
              put("fileName", fileName)
              put("cachePath", cachePath)
            }
          }
        }
        val content = readUriText(streamUri)
        if (content != null) {
          return JSONObject().apply {
            put("type", "open_file")
            put("fileName", fileName)
            put("content", content)
          }
        }
      }

      val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim() ?: ""
      val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim() ?: ""
      if (sharedText.isNotEmpty()) {
        val extractedUrl = extractFirstUrl(sharedText)
        if (extractedUrl != null && sharedText.length <= 600) {
          return JSONObject().apply {
            put("type", "open_url")
            put("url", extractedUrl)
            put("title", subject)
          }
        }
        return JSONObject().apply {
          put("type", "share_text")
          put("title", subject)
          put("text", sharedText)
        }
      }
    }
    return null
  }

  private fun handleIncomingIntent(intent: Intent?, pushIfReady: Boolean) {
    val payload = parseIncomingIntent(intent) ?: return
    if (pushIfReady && mainWebView != null) {
      pendingIncomingIntent = null
      runOnUiThread {
        dispatchJsCallback("__docrunAndroidIntent", null, payload)
      }
    } else {
      pendingIncomingIntent = payload
    }
  }

  override fun finish() {
    super.finish()
    if (BuildConfig.EINK_EDITION) {
      @Suppress("DEPRECATION")
      overridePendingTransition(0, 0)
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    mainWebView = webView
    webView.addJavascriptInterface(AndroidBridge(), "DocRunAndroid")
    if (BuildConfig.EINK_EDITION) {
      webView.overScrollMode = View.OVER_SCROLL_NEVER
      webView.isVerticalFadingEdgeEnabled = false
      webView.isHorizontalFadingEdgeEnabled = false
      webView.isScrollbarFadingEnabled = false
    }
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val isOverlayOpen = readerOverlay?.visibility == View.VISIBLE
    if (!isOverlayOpen && (volumePagingEnabled || BuildConfig.EINK_EDITION)) {
      val code = event.keyCode
      val delta = when (code) {
        KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_PAGE_DOWN -> 1
        KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_PAGE_UP -> -1
        else -> 0
      }
      if (delta != 0) {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
          runOnUiThread {
            mainWebView?.evaluateJavascript(
              "window.__docrunHardwarePageTurn && window.__docrunHardwarePageTurn($delta);",
              null
            )
          }
        }
        return true
      }
    }
    return super.dispatchKeyEvent(event)
  }

  private fun dp(value: Int): Int {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      value.toFloat(),
      resources.displayMetrics
    ).toInt()
  }

  private fun applySystemBarStyle(bgHex: String, isLight: Boolean) {
    currentBarBgHex = bgHex
    currentBarLight = isLight
    try {
      val color = Color.parseColor(bgHex)
      window.decorView.setBackgroundColor(color)
      findViewById<View>(android.R.id.content)?.setBackgroundColor(color)
      @Suppress("DEPRECATION")
      window.statusBarColor = Color.TRANSPARENT
      @Suppress("DEPRECATION")
      window.navigationBarColor = Color.TRANSPARENT
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        window.isNavigationBarContrastEnforced = false
      }
      val controller = WindowInsetsControllerCompat(window, window.decorView)
      controller.isAppearanceLightStatusBars = isLight
      controller.isAppearanceLightNavigationBars = isLight

      // Keep reader overlay toolbar synced with active theme
      readerToolbar?.setBackgroundColor(color)
      val fg = if (isLight) Color.parseColor("#0f172a") else Color.parseColor("#f1f5f9")
      val muted = if (isLight) Color.parseColor("#475569") else Color.parseColor("#94a3b8")
      readerTitleView?.setTextColor(fg)
      readerBackBtn?.setTextColor(muted)
      readerRefreshBtn?.setTextColor(muted)
      readerExternalBtn?.setTextColor(muted)
    } catch (_: Throwable) {
      // Ignore malformed color input
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun ensureReaderOverlay(): WebView {
    readerWebView?.let { return it }

    val contentRoot = findViewById<ViewGroup>(android.R.id.content)
    val overlay = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      visibility = View.GONE
      isClickable = true
      isFocusable = true
      setBackgroundColor(Color.parseColor(currentBarBgHex))
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    }

    val fg = if (currentBarLight) Color.parseColor("#0f172a") else Color.parseColor("#f1f5f9")
    val muted = if (currentBarLight) Color.parseColor("#475569") else Color.parseColor("#94a3b8")

    val toolbar = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setBackgroundColor(Color.parseColor(currentBarBgHex))
      setPadding(dp(10), dp(8), dp(10), dp(8))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    }

    val backBtn = TextView(this).apply {
      text = "关闭"
      setTextColor(muted)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      setPadding(dp(10), dp(6), dp(10), dp(6))
      setOnClickListener { hideReaderOverlay() }
    }

    val titleView = TextView(this).apply {
      text = "网页验证与浏览"
      setTextColor(fg)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(8), 0, dp(8), 0)
      layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }

    val refreshBtn = TextView(this).apply {
      text = "刷新"
      setTextColor(muted)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
      setPadding(dp(8), dp(6), dp(8), dp(6))
      setOnClickListener {
        readerWebView?.reload()
      }
    }

    val externalBtn = TextView(this).apply {
      text = "浏览器"
      setTextColor(muted)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
      setPadding(dp(8), dp(6), dp(8), dp(6))
      setOnClickListener {
        val u = readerWebView?.url?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
          ?: pendingFetchUrl
        if (!u.isNullOrBlank()) {
          try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(u))
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
          } catch (_: Throwable) {}
        }
      }
    }

    val pillBg = GradientDrawable().apply {
      setColor(Color.parseColor("#0284c7"))
      cornerRadius = dp(8).toFloat()
    }
    val extractBtn = TextView(this).apply {
      text = "提取正文"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
      background = pillBg
      setPadding(dp(12), dp(6), dp(12), dp(6))
      setOnClickListener {
        if (baiduOAuthMode) {
          captureBaiduOAuthCallbackFromOverlay(manual = true)
        } else {
          captureAndPushFromOverlay()
        }
      }
    }

    toolbar.addView(backBtn)
    toolbar.addView(titleView)
    toolbar.addView(refreshBtn)
    toolbar.addView(externalBtn)
    toolbar.addView(extractBtn)

    val divider = View(this).apply {
      setBackgroundColor(Color.parseColor("#3364748b"))
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1))
    }

    val wv = WebView(this).apply {
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        0,
        1f
      )
      if (BuildConfig.EINK_EDITION) {
        overScrollMode = View.OVER_SCROLL_NEVER
        isVerticalFadingEdgeEnabled = false
        isHorizontalFadingEdgeEnabled = false
        isScrollbarFadingEnabled = false
      }
      settings.javaScriptEnabled = true
      settings.javaScriptCanOpenWindowsAutomatically = true
      settings.domStorageEnabled = true
      @Suppress("DEPRECATION")
      settings.databaseEnabled = true
      settings.useWideViewPort = true
      settings.loadWithOverviewMode = true
      settings.builtInZoomControls = true
      settings.displayZoomControls = false
      settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
      // Keep Android System WebView's authentic default User-Agent so it stays consistent
      // with Chromium's Sec-CH-UA Client Hints headers during interactive verification.

      CookieManager.getInstance().setAcceptCookie(true)
      CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)

      webChromeClient = object : WebChromeClient() {
        override fun onReceivedTitle(view: WebView?, title: String?) {
          if (!title.isNullOrBlank()) {
            readerTitleView?.text = title
            if (!baiduOAuthMode && pendingFetchId != null && isEarlyVerificationTitleOrUrl(view?.url ?: "", title)) {
              revealPendingVerificationImmediately(view?.url ?: pendingFetchUrl ?: "")
            }
          }
        }
      }

      webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(
          view: WebView?,
          request: WebResourceRequest?
        ): Boolean {
          val u = request?.url?.toString() ?: return false
          if (baiduOAuthMode && u.startsWith("docrun://oauth/baidu")) {
            baiduOAuthCaptured = true
            hideReaderOverlay()
            dispatchJsCallback("__docrunBaiduOAuth", null, JSONObject().apply { put("url", u) })
            return true
          }
          return !(u.startsWith("http://") || u.startsWith("https://") || u.startsWith("about:") || u.startsWith("blob:"))
        }

        override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
          super.onPageStarted(view, url, favicon)
          if (!baiduOAuthMode && pendingFetchId != null && !url.isNullOrBlank() && isEarlyVerificationTitleOrUrl(url, "")) {
            revealPendingVerificationImmediately(url)
          }
        }

        override fun onPageFinished(view: WebView?, url: String?) {
          super.onPageFinished(view, url)
          if (!url.isNullOrBlank() && readerTitleView?.text.isNullOrBlank()) {
            readerTitleView?.text = url
          }
          CookieManager.getInstance().flush()
          if (baiduOAuthMode) {
            checkBaiduOAuthAutoCapture(url)
          } else {
            schedulePendingFetchSettle()
          }
        }
      }
    }

    overlay.addView(toolbar)
    overlay.addView(divider)
    overlay.addView(wv)
    contentRoot.addView(overlay)

    readerOverlay = overlay
    readerToolbar = toolbar
    readerBackBtn = backBtn
    readerRefreshBtn = refreshBtn
    readerExternalBtn = externalBtn
    readerTitleView = titleView
    readerExtractBtn = extractBtn
    readerWebView = wv
    return wv
  }

  private fun showReaderOverlay() {
    readerOverlay?.let { overlay ->
      overlay.alpha = 1f
      overlay.isClickable = true
      overlay.isFocusable = true
      overlay.visibility = View.VISIBLE
      overlay.bringToFront()
      // Re-add so this callback sits above Tauri's back-button callback (LIFO order):
      // while the native overlay is visible, back must close it, not the web UI.
      overlayBackCallback.remove()
      onBackPressedDispatcher.addCallback(this, overlayBackCallback)
      overlayBackCallback.isEnabled = true
    }
  }

  private fun prepareHiddenOverlayForFetch() {
    readerOverlay?.let { overlay ->
      // Keep full measured screen dimensions (INVISIBLE instead of GONE 0x0) so WebView
      // lays out pages normally while remaining hidden and non-interactive during headless fetch.
      overlay.alpha = 0f
      overlay.isClickable = false
      overlay.isFocusable = false
      overlay.visibility = View.INVISIBLE
      overlayBackCallback.isEnabled = false
    }
  }

  private fun hideReaderOverlay() {
    readerOverlay?.let { overlay ->
      overlay.alpha = 1f
      overlay.visibility = View.GONE
    }
    overlayBackCallback.isEnabled = false
    if (baiduOAuthMode) {
      baiduOAuthMode = false
      baiduOAuthCaptured = false
      readerExtractBtn?.text = "提取正文"
    }
  }

  private fun isEarlyVerificationTitleOrUrl(url: String, title: String): Boolean {
    val u = url.lowercase()
    val t = title.lowercase()
    return u.contains("/cdn-cgi/challenge-platform") ||
      u.contains("__cf_chl_") ||
      u.contains("wappoc_appmsgcaptcha") ||
      u.contains("/mp/verify") ||
      u.contains("/captcha/") ||
      t.contains("just a moment") ||
      t.contains("attention required") ||
      t.contains("checking your browser") ||
      t.contains("请稍候") ||
      t.contains("安全验证") ||
      t.contains("人机验证") ||
      t.contains("环境异常")
  }

  private fun revealPendingVerificationImmediately(currentUrl: String) {
    val reqId = pendingFetchId ?: return
    val effectiveUrl = currentUrl.ifBlank { pendingFetchUrl ?: "" }
    pendingFetchId = null
    pendingFetchUrl = null
    clearPendingFetchTimers()
    showReaderOverlay()
    val payload = JSONObject().apply {
      put("status", "needs_verification")
      put("final_url", effectiveUrl)
      put("html", "")
      put("reason", "检测到站点安全验证，已立即打开内置页面（若无法通过请点右上角「浏览器」）")
    }
    dispatchJsCallback("__docrunResolveAndroidReader", reqId, payload)
  }

  private fun checkBaiduOAuthAutoCapture(url: String?) {
    if (!baiduOAuthMode || baiduOAuthCaptured) return
    val u = url ?: ""
    if (u.contains("openapi.baidu.com") || u.contains("login_success") || u.contains("#access_token=") || u.contains("?code=")) {
      captureBaiduOAuthCallbackFromOverlay(manual = false)
    }
  }

  private fun captureBaiduOAuthCallbackFromOverlay(manual: Boolean) {
    val wv = readerWebView ?: return
    val js = """
      (function() {
        try {
          var href = location.href || "";
          var oobCode = "";
          var bodyText = (document.body && document.body.innerText) ? document.body.innerText : "";
          var isOobPage = bodyText.indexOf("复制授权码") >= 0 || bodyText.indexOf("本授权码一次性有效") >= 0 || href.indexOf("login_success") >= 0;
          if (isOobPage) {
            var el = document.getElementById("Verifier") || document.querySelector("input[name='code']") || document.querySelector(".oauth-code");
            if (el) {
              oobCode = (el.value || el.textContent || "").trim();
            }
            if (!oobCode) {
              var inputs = document.querySelectorAll("input, textarea");
              for (var i = 0; i < inputs.length; i++) {
                var v = (inputs[i].value || "").trim();
                if (/^[0-9a-fA-F]{20,64}$/.test(v)) {
                  oobCode = v;
                  break;
                }
              }
            }
          }
          return JSON.stringify({ url: href, oobCode: oobCode });
        } catch (e) {
          return JSON.stringify({ url: location.href || "", oobCode: "" });
        }
      })();
    """
    wv.evaluateJavascript(js) { raw ->
      var finalUrl = wv.url ?: ""
      var oobCode = ""
      try {
        if (!raw.isNullOrBlank() && raw != "null") {
          val unwrapped = JSONObject("{\"v\":$raw}").getString("v")
          val obj = JSONObject(unwrapped)
          finalUrl = obj.optString("url", finalUrl)
          oobCode = obj.optString("oobCode", "")
        }
      } catch (_: Throwable) {}

      val hasCallback = finalUrl.contains("login_success") ||
        finalUrl.contains("access_token=") ||
        finalUrl.contains("?code=") ||
        finalUrl.contains("&code=") ||
        oobCode.isNotEmpty()
      if (hasCallback) {
        baiduOAuthCaptured = true
        hideReaderOverlay()
        val effectiveUrl = if (
          !finalUrl.contains("code=") &&
          !finalUrl.contains("access_token=") &&
          oobCode.isNotEmpty()
        ) {
          "https://openapi.baidu.com/oauth/2.0/login_success?code=$oobCode"
        } else {
          finalUrl
        }
        val payload = JSONObject().apply {
          put("url", effectiveUrl)
        }
        dispatchJsCallback("__docrunBaiduOAuth", null, payload)
      } else {
        baiduOAuthCaptured = false
        if (manual) {
          readerTitleView?.text = "尚未完成授权，请点击页面中的同意授权按钮"
        }
      }
    }
  }

  private fun clearPendingFetchTimers() {
    pendingSettleRunnable?.let { mainHandler.removeCallbacks(it) }
    pendingTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
    pendingSettleRunnable = null
    pendingTimeoutRunnable = null
  }

  private fun schedulePendingFetchSettle() {
    if (pendingFetchId == null) return
    pendingSettleRunnable?.let { mainHandler.removeCallbacks(it) }
    val runnable = Runnable { finalizePendingHeadlessFetch() }
    pendingSettleRunnable = runnable
    mainHandler.postDelayed(runnable, 600L)
  }

  private fun detectVerificationReason(
    requestedUrl: String,
    finalUrl: String,
    title: String,
    text: String,
    html: String
  ): String? {
    val urlLower = finalUrl.lowercase()
    val reqLower = requestedUrl.lowercase()
    val combined = "${title}\n${text}".lowercase()
    val htmlLower = html.take(12000).lowercase()
    val textLen = text.replace(Regex("\\s+"), "").length

    if (
      urlLower.contains("wappoc_appmsgcaptcha") ||
      urlLower.contains("/mp/verify") ||
      urlLower.contains("verifycode") ||
      urlLower.contains("sec.weixin.qq.com")
    ) {
      return "目标页面触发了微信环境验证，请在下方完成验证后点击右上角「提取正文」"
    }
    if (urlLower.contains("/cdn-cgi/challenge-platform") || urlLower.contains("__cf_chl_")) {
      return "检测到 Cloudflare 安全验证，请完成后点击「提取正文」（或点右上角「浏览器」打开）"
    }

    // Only inspect visible text / HTML widget markers when the page has short text
    // so already-verified articles that include Turnstile/reCAPTCHA footer scripts never false-positive.
    if (textLen <= 900) {
      val wechatMarkers = listOf("环境异常", "当前环境异常", "去验证", "完成验证后即可继续访问")
      if (wechatMarkers.any { combined.contains(it) }) {
        return "检测到微信安全验证，请在当前页面完成验证后点击右上角「提取正文」"
      }

      val textMarkers = listOf(
        "请完成安全验证",
        "人机验证",
        "滑动验证",
        "访问过于频繁",
        "just a moment",
        "checking your browser",
        "attention required! | cloudflare",
        "enable javascript and cookies to continue",
        "verify you are human"
      )
      if (textMarkers.any { combined.contains(it) }) {
        return "目标站点要求安全验证，请完成验证后点击右上角「提取正文」（或点「浏览器」打开）"
      }

      if (textLen <= 500) {
        val widgetMarkers = listOf("cf-challenge", "cf-turnstile", "g-recaptcha", "h-captcha", "hcaptcha")
        if (widgetMarkers.any { htmlLower.contains(it) }) {
          return "目标站点要求安全验证，请完成验证后点击右上角「提取正文」（或点「浏览器」打开）"
        }
      }
    }

    if (textLen < 40 && (reqLower.contains("mp.weixin.qq.com") || urlLower.contains("captcha"))) {
      return "页面尚未完成验证或正文为空，请在当前页面查看后点击「提取正文」"
    }
    return null
  }

  private fun evaluateReaderSnapshot(callback: (url: String, title: String, text: String, html: String) -> Unit) {
    val wv = readerWebView
    if (wv == null) {
      callback("", "", "", "")
      return
    }
    wv.evaluateJavascript(SNAPSHOT_JS) { raw ->
      var url = wv.url ?: ""
      var title = wv.title ?: ""
      var text = ""
      var html = ""
      try {
        if (!raw.isNullOrBlank() && raw != "null") {
          // evaluateJavascript returns a JSON-encoded string literal when JS returns a string
          val unwrapped = JSONObject("{\"v\":$raw}").getString("v")
          val obj = JSONObject(unwrapped)
          url = obj.optString("url", url)
          title = obj.optString("title", title)
          text = obj.optString("text", "")
          html = obj.optString("html", "")
        }
      } catch (_: Throwable) {
        // Fallback to empty snapshot
      }
      callback(url, title, text, html)
    }
  }

  private fun dispatchJsCallback(fnName: String, requestId: String?, payload: JSONObject) {
    val mwv = mainWebView ?: return
    val escapedJson = JSONObject.quote(payload.toString())
      .replace("\u2028", "\\u2028")
      .replace("\u2029", "\\u2029")
    val script = if (requestId != null) {
      val escapedId = JSONObject.quote(requestId)
      "window.$fnName && window.$fnName($escapedId, JSON.parse($escapedJson));"
    } else {
      "window.$fnName && window.$fnName(JSON.parse($escapedJson));"
    }
    mwv.evaluateJavascript(script, null)
  }

  private fun finalizePendingHeadlessFetch() {
    val reqId = pendingFetchId ?: return
    val reqUrl = pendingFetchUrl ?: ""
    pendingFetchId = null
    pendingFetchUrl = null
    clearPendingFetchTimers()

    evaluateReaderSnapshot { finalUrl, title, text, html ->
      val effectiveUrl = finalUrl.ifBlank { reqUrl }
      val reason = detectVerificationReason(reqUrl, effectiveUrl, title, text, html)
      val payload = JSONObject()
      if (reason != null || html.trim().isEmpty()) {
        // Verification needed -> reveal the in-app WebView overlay right away!
        showReaderOverlay()
        payload.put("status", "needs_verification")
        payload.put("final_url", effectiveUrl)
        payload.put("html", "")
        payload.put("reason", reason ?: "请在内置页面完成验证后点击右上角「提取正文」")
      } else {
        hideReaderOverlay()
        payload.put("status", "extracted")
        payload.put("final_url", effectiveUrl)
        payload.put("html", html)
        payload.put("reason", JSONObject.NULL)
      }
      dispatchJsCallback("__docrunResolveAndroidReader", reqId, payload)
    }
  }

  private fun captureAndPushFromOverlay() {
    evaluateReaderSnapshot { finalUrl, title, text, html ->
      val reason = detectVerificationReason(finalUrl, finalUrl, title, text, html)
      val payload = JSONObject()
      if (reason == null && html.trim().isNotEmpty()) {
        hideReaderOverlay()
        payload.put("status", "extracted")
        payload.put("final_url", finalUrl)
        payload.put("html", html)
        payload.put("reason", JSONObject.NULL)
        dispatchJsCallback("__docrunPushAndroidReader", null, payload)
      } else {
        readerTitleView?.text = "仍在验证页，请完成验证后再点提取"
      }
    }
  }

  inner class AndroidBridge {
    @JavascriptInterface
    fun setSystemBars(bgHex: String, isLight: Boolean) {
      getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_BG, bgHex)
        .putBoolean(KEY_LIGHT, isLight)
        .apply()
      runOnUiThread {
        applySystemBarStyle(bgHex, isLight)
      }
    }

    @JavascriptInterface
    fun isEinkEdition(): Boolean {
      return BuildConfig.EINK_EDITION
    }

    @JavascriptInterface
    fun setVolumePagingEnabled(enabled: Boolean) {
      volumePagingEnabled = enabled || BuildConfig.EINK_EDITION
    }

    @JavascriptInterface
    fun setImmersiveFullscreen(enabled: Boolean) {
      runOnUiThread {
        applyImmersiveFullscreen(enabled)
      }
    }

    @JavascriptInterface
    fun consumePendingIntent(): String {
      val payload = pendingIncomingIntent ?: return ""
      pendingIncomingIntent = null
      return payload.toString()
    }

    @JavascriptInterface
    fun installApk(filePath: String): Boolean {
      return try {
        val file = File(filePath)
        if (!file.exists()) return false
        val uri = FileProvider.getUriForFile(
          this@MainActivity,
          "${BuildConfig.APPLICATION_ID}.fileprovider",
          file
        )
        runOnUiThread {
          try {
            val intent = Intent(Intent.ACTION_VIEW).apply {
              setDataAndType(uri, "application/vnd.android.package-archive")
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
          } catch (_: Throwable) {
            // Ignore if installer cannot launch
          }
        }
        true
      } catch (_: Throwable) {
        false
      }
    }

    @JavascriptInterface
    fun openExternalUrl(url: String) {
      runOnUiThread {
        try {
          val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
          intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          startActivity(intent)
        } catch (_: Throwable) {
          // Ignore if no browser installed
        }
      }
    }

    @JavascriptInterface
    fun hasCamera(): Boolean {
      return hasCameraHardware()
    }

    @JavascriptInterface
    fun capturePhoto(requestId: String) {
      runOnUiThread {
        if (!hasCameraHardware()) {
          dispatchMediaResult(
            requestId,
            JSONObject().apply {
              put("ok", false)
              put("cancelled", false)
              put("error", "当前设备未检测到可用摄像头")
            }
          )
          return@runOnUiThread
        }
        pendingMediaRequestId = requestId
        val granted = ContextCompat.checkSelfPermission(
          this@MainActivity,
          Manifest.permission.CAMERA
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) {
          launchSystemCamera(requestId)
        } else {
          cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
      }
    }

    @JavascriptInterface
    fun scanQrCode(requestId: String) {
      runOnUiThread {
        if (!hasCameraHardware()) {
          dispatchMediaResult(
            requestId,
            JSONObject().apply {
              put("ok", false)
              put("cancelled", false)
              put("error", "当前设备未检测到可用摄像头，请改用 6 位配对码连接")
            }
          )
          return@runOnUiThread
        }
        pendingQrRequestId = requestId
        val granted = ContextCompat.checkSelfPermission(
          this@MainActivity,
          Manifest.permission.CAMERA
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) {
          launchQrScanner(requestId)
        } else {
          qrCameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
      }
    }

    @JavascriptInterface
    fun pickPhotos(requestId: String) {
      runOnUiThread {
        pendingMediaRequestId = requestId
        try {
          pickPhotosLauncher.launch(
            PickVisualMediaRequest.Builder()
              .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly)
              .build()
          )
        } catch (e: Throwable) {
          pendingMediaRequestId = null
          dispatchMediaResult(
            requestId,
            JSONObject().apply {
              put("ok", false)
              put("cancelled", false)
              put("error", "无法打开相册: ${e.message ?: "unknown"}")
            }
          )
        }
      }
    }

    @JavascriptInterface
    fun pickAttachments(requestId: String) {
      runOnUiThread {
        pendingMediaRequestId = requestId
        try {
          pickFilesLauncher.launch(arrayOf("*/*"))
        } catch (e: Throwable) {
          pendingMediaRequestId = null
          dispatchMediaResult(
            requestId,
            JSONObject().apply {
              put("ok", false)
              put("cancelled", false)
              put("error", "无法打开文件选择器: ${e.message ?: "unknown"}")
            }
          )
        }
      }
    }

    @JavascriptInterface
    fun openAttachment(absPath: String, mimeType: String, shareOnly: Boolean): Boolean {
      return try {
        val file = File(absPath)
        if (!file.exists()) return false
        val uri = resolveFileProviderUri(file)
        val effectiveMime = mimeType.ifBlank { "*/*" }
        runOnUiThread {
          try {
            if (shareOnly) {
              val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = effectiveMime
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              }
              val chooser = Intent.createChooser(shareIntent, "分享附件").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
              }
              startActivity(chooser)
            } else {
              val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, effectiveMime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
              }
              try {
                startActivity(viewIntent)
              } catch (_: Throwable) {
                val chooser = Intent.createChooser(viewIntent, "选择应用打开附件").apply {
                  addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(chooser)
              }
            }
          } catch (_: Throwable) {
            // Ignore if no handler available
          }
        }
        true
      } catch (_: Throwable) {
        false
      }
    }

    @JavascriptInterface
    fun baiduOpenOAuth(authUrl: String) {
      runOnUiThread {
        clearPendingFetchTimers()
        pendingFetchId = null
        pendingFetchUrl = null
        val wv = ensureReaderOverlay()
        baiduOAuthMode = true
        baiduOAuthCaptured = false
        readerTitleView?.text = "百度网盘官方 OAuth 授权"
        readerExtractBtn?.text = "读取授权"
        showReaderOverlay()
        wv.loadUrl(authUrl)
      }
    }

    @JavascriptInterface
    fun readerOpenWebview(url: String) {
      runOnUiThread {
        clearPendingFetchTimers()
        pendingFetchId = null
        pendingFetchUrl = url
        val wv = ensureReaderOverlay()
        baiduOAuthMode = false
        baiduOAuthCaptured = false
        readerExtractBtn?.text = "提取正文"
        val wasHidden = readerOverlay?.visibility != View.VISIBLE
        showReaderOverlay()
        if (url.isNotBlank() && (wasHidden || wv.url != url)) {
          readerTitleView?.text = url
          wv.loadUrl(url)
        }
      }
    }

    @JavascriptInterface
    fun readerWebviewFetch(requestId: String, url: String) {
      runOnUiThread {
        // Cancel any previous pending fetch cleanly
        clearPendingFetchTimers()
        val wv = ensureReaderOverlay()
        baiduOAuthMode = false
        baiduOAuthCaptured = false
        readerExtractBtn?.text = "提取正文"
        prepareHiddenOverlayForFetch()
        pendingFetchId = requestId
        pendingFetchUrl = url
        readerTitleView?.text = url

        val timeoutRunnable = Runnable { finalizePendingHeadlessFetch() }
        pendingTimeoutRunnable = timeoutRunnable
        mainHandler.postDelayed(timeoutRunnable, 5000L)

        wv.loadUrl(url)
      }
    }

    @JavascriptInterface
    fun readerWebviewCapture(requestId: String) {
      runOnUiThread {
        evaluateReaderSnapshot { finalUrl, title, text, html ->
          val reason = detectVerificationReason(finalUrl, finalUrl, title, text, html)
          val payload = JSONObject()
          if (reason != null || html.trim().isEmpty()) {
            showReaderOverlay()
            payload.put("status", "needs_verification")
            payload.put("final_url", finalUrl)
            payload.put("html", "")
            payload.put("reason", reason ?: "当前页面仍在验证或尚未加载完成，请完成后再提取")
          } else {
            hideReaderOverlay()
            payload.put("status", "extracted")
            payload.put("final_url", finalUrl)
            payload.put("html", html)
            payload.put("reason", JSONObject.NULL)
          }
          dispatchJsCallback("__docrunResolveAndroidReader", requestId, payload)
        }
      }
    }
  }
}
