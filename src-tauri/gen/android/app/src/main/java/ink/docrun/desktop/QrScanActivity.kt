package ink.docrun.desktop

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.ResultPoint
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.journeyapps.barcodescanner.BarcodeCallback
import com.journeyapps.barcodescanner.BarcodeResult
import com.journeyapps.barcodescanner.CameraPreview
import com.journeyapps.barcodescanner.DecoratedBarcodeView
import com.journeyapps.barcodescanner.DefaultDecoderFactory
import com.journeyapps.barcodescanner.Size
import com.journeyapps.barcodescanner.camera.CameraSettings
import java.io.ByteArrayOutputStream

/**
 * Dedicated portrait QR scanner activity for DocRun Remote Link pairing.
 *
 * Replaces stock zxing CaptureActivity so we have:
 * - Guaranteed portrait orientation + Android 15/16 edge-to-edge system bar inset handling
 * - Continuous autofocus + QR-only TRY_HARDER + mixed normal/inverted decoding
 * - Built-in flashlight toggle and "Pick QR from Gallery" fallback
 * - Explicit Chinese error reporting if the camera fails to initialize
 */
class QrScanActivity : AppCompatActivity() {
  companion object {
    const val EXTRA_QR_TEXT = "docrun_qr_text"
    const val EXTRA_QR_ERROR = "docrun_qr_error"
    const val RESULT_ERROR = Activity.RESULT_FIRST_USER
  }

  private lateinit var barcodeView: DecoratedBarcodeView
  private lateinit var topBar: LinearLayout
  private lateinit var bottomBar: LinearLayout
  private lateinit var hintText: TextView
  private lateinit var torchBtn: TextView
  private var torchOn: Boolean = false
  private var finishedScan: Boolean = false

  private val pickQrPhotoLauncher = registerForActivityResult(
    ActivityResultContracts.PickVisualMedia()
  ) { uri ->
    if (uri == null) return@registerForActivityResult
    hintText.text = "正在识别相册图片中的二维码…"
    Thread {
      val decoded = decodeQrFromUri(uri)
      runOnUiThread {
        if (!decoded.isNullOrBlank()) {
          deliverSuccess(decoded.trim())
        } else {
          hintText.text = "未在所选图片中识别到二维码，请换一张清晰截图或直接扫码"
        }
      }
    }.start()
  }

  private fun dp(v: Int): Int {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      v.toFloat(),
      resources.displayMetrics
    ).toInt()
  }

  private fun pillBg(fillColor: Int, strokeColor: Int): GradientDrawable {
    return GradientDrawable().apply {
      shape = GradientDrawable.RECTANGLE
      cornerRadius = dp(18).toFloat()
      setColor(fillColor)
      setStroke(dp(1), strokeColor)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    WindowInsetsControllerCompat(window, window.decorView).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }

    val root = FrameLayout(this).apply {
      setBackgroundColor(Color.BLACK)
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    }

    // Full-screen ZXing DecoratedBarcodeView with optimized portrait QR settings
    barcodeView = DecoratedBarcodeView(this).apply {
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
      statusView?.visibility = View.GONE
    }

    val hints = mapOf(
      DecodeHintType.TRY_HARDER to true,
      DecodeHintType.CHARACTER_SET to "UTF-8"
    )
    // scanType = 2 enables mixed normal + inverted QR scanning
    barcodeView.barcodeView.decoderFactory = DefaultDecoderFactory(
      listOf(BarcodeFormat.QR_CODE),
      hints,
      "UTF-8",
      2
    )

    val settings = CameraSettings().apply {
      requestedCameraId = 0
      isAutoFocusEnabled = true
      isContinuousFocusEnabled = true
      isBarcodeSceneModeEnabled = true
      focusMode = CameraSettings.FocusMode.CONTINUOUS
    }
    barcodeView.barcodeView.cameraSettings = settings

    val screenW = resources.displayMetrics.widthPixels
    val boxSize = (screenW * 0.70f).toInt().coerceIn(dp(220), dp(340))
    barcodeView.barcodeView.framingRectSize = Size(boxSize, boxSize)

    barcodeView.barcodeView.addStateListener(object : CameraPreview.StateListener {
      override fun previewSized() {}
      override fun previewStarted() {}
      override fun previewStopped() {}
      override fun cameraError(error: Exception?) {
        if (finishedScan) return
        finishedScan = true
        val msg = error?.message?.takeIf { it.isNotBlank() } ?: "相机初始化失败"
        setResult(
          RESULT_ERROR,
          Intent().putExtra(EXTRA_QR_ERROR, "无法打开摄像头进行扫码: $msg")
        )
        finish()
      }
      override fun cameraClosed() {}
    })

    barcodeView.setTorchListener(object : DecoratedBarcodeView.TorchListener {
      override fun onTorchOn() {
        torchOn = true
        updateTorchButton()
      }

      override fun onTorchOff() {
        torchOn = false
        updateTorchButton()
      }
    })

    root.addView(barcodeView)

    // Top overlay bar (Close / Title / Pick from Gallery)
    topBar = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setBackgroundColor(Color.parseColor("#88000000"))
      setPadding(dp(12), dp(10), dp(12), dp(10))
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.TOP
      )
    }

    val closeBtn = TextView(this).apply {
      text = "✕ 关闭"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      setPadding(dp(12), dp(7), dp(12), dp(7))
      background = pillBg(Color.parseColor("#55FFFFFF"), Color.parseColor("#66FFFFFF"))
      setOnClickListener {
        setResult(Activity.RESULT_CANCELED)
        finish()
      }
    }

    val titleView = TextView(this).apply {
      text = "扫一扫配对"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      gravity = Gravity.CENTER
      layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
    }

    val albumBtn = TextView(this).apply {
      text = "相册"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      setPadding(dp(14), dp(7), dp(14), dp(7))
      background = pillBg(Color.parseColor("#CC0284C7"), Color.parseColor("#6638BDF8"))
      setOnClickListener {
        try {
          pickQrPhotoLauncher.launch(
            PickVisualMediaRequest.Builder()
              .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly)
              .build()
          )
        } catch (_: Throwable) {
          hintText.text = "无法打开系统相册，请直接对准二维码或使用 6 位配对码"
        }
      }
    }

    topBar.addView(closeBtn)
    topBar.addView(titleView)
    topBar.addView(albumBtn)
    root.addView(topBar)

    // Bottom overlay bar (Prompt + Flashlight toggle)
    bottomBar = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setBackgroundColor(Color.parseColor("#88000000"))
      setPadding(dp(16), dp(14), dp(16), dp(18))
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.BOTTOM
      )
    }

    hintText = TextView(this).apply {
      text = "请将电脑端 DocRun 配对二维码对准取景框"
      setTextColor(Color.parseColor("#F1F5F9"))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      gravity = Gravity.CENTER
    }

    torchBtn = TextView(this).apply {
      text = "开启手电筒"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      setPadding(dp(18), dp(8), dp(18), dp(8))
      background = pillBg(Color.parseColor("#55FFFFFF"), Color.parseColor("#66FFFFFF"))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      ).apply {
        topMargin = dp(12)
      }
      setOnClickListener {
        try {
          if (torchOn) {
            barcodeView.setTorchOff()
          } else {
            barcodeView.setTorchOn()
          }
        } catch (_: Throwable) {
          // Device may lack flash hardware
        }
      }
    }

    bottomBar.addView(hintText)
    bottomBar.addView(torchBtn)
    root.addView(bottomBar)

    // Respect Android 15/16 edge-to-edge status bar, cutout, and navigation bar insets
    ViewCompat.setOnApplyWindowInsetsListener(root) { _, windowInsets ->
      val insets = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      topBar.setPadding(
        dp(12) + insets.left,
        dp(10) + insets.top,
        dp(12) + insets.right,
        dp(10)
      )
      bottomBar.setPadding(
        dp(16) + insets.left,
        dp(14),
        dp(16) + insets.right,
        dp(18) + insets.bottom
      )
      WindowInsetsCompat.CONSUMED
    }

    setContentView(root)
    ViewCompat.requestApplyInsets(root)

    barcodeView.decodeContinuous(object : BarcodeCallback {
      override fun barcodeResult(result: BarcodeResult?) {
        val text = result?.text?.trim()
        if (!text.isNullOrEmpty()) {
          deliverSuccess(text)
        }
      }

      override fun possibleResultPoints(resultPoints: MutableList<ResultPoint>?) {}
    })
  }

  private fun updateTorchButton() {
    torchBtn.text = if (torchOn) "关闭手电筒" else "开启手电筒"
    torchBtn.background = if (torchOn) {
      pillBg(Color.parseColor("#CCF59E0B"), Color.parseColor("#99FDE68A"))
    } else {
      pillBg(Color.parseColor("#55FFFFFF"), Color.parseColor("#66FFFFFF"))
    }
  }

  private fun deliverSuccess(text: String) {
    if (finishedScan) return
    finishedScan = true
    barcodeView.pause()
    setResult(Activity.RESULT_OK, Intent().putExtra(EXTRA_QR_TEXT, text))
    finish()
  }

  private fun decodeQrFromUri(uri: Uri): String? {
    return try {
      val bytes = ByteArrayOutputStream().use { baos ->
        contentResolver.openInputStream(uri)?.use { input ->
          val buf = ByteArray(16 * 1024)
          var total = 0
          while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            total += n
            if (total > 20 * 1024 * 1024) return null
            baos.write(buf, 0, n)
          }
        } ?: return null
        baos.toByteArray()
      }

      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      val rawW = bounds.outWidth
      val rawH = bounds.outHeight
      if (rawW <= 0 || rawH <= 0) return null

      var sample = 1
      while (maxOf(rawW / sample, rawH / sample) > 1600) {
        sample *= 2
      }
      val opts = BitmapFactory.Options().apply {
        inSampleSize = sample
        inPreferredConfig = Bitmap.Config.ARGB_8888
      }
      val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
      try {
        val w = bmp.width
        val h = bmp.height
        val pixels = IntArray(w * h)
        bmp.getPixels(pixels, 0, w, 0, 0, w, h)
        val source = RGBLuminanceSource(w, h, pixels)
        val reader = MultiFormatReader().apply {
          setHints(
            mapOf(
              DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
              DecodeHintType.TRY_HARDER to true,
              DecodeHintType.CHARACTER_SET to "UTF-8"
            )
          )
        }
        try {
          reader.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
        } catch (_: Throwable) {
          reader.reset()
          try {
            reader.decodeWithState(BinaryBitmap(GlobalHistogramBinarizer(source))).text
          } catch (_: Throwable) {
            null
          }
        }
      } finally {
        bmp.recycle()
      }
    } catch (_: Throwable) {
      null
    }
  }

  override fun onResume() {
    super.onResume()
    if (!finishedScan) {
      barcodeView.resume()
    }
  }

  override fun onPause() {
    barcodeView.pause()
    super.onPause()
  }
}
