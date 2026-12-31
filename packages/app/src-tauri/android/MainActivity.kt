package com.bettersageread.dev

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import android.view.KeyEvent
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

class MainActivity : TauriActivity() {
  private var webViewRef: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    handleShareIntent(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handleShareIntent(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
    if (keyCode == KeyEvent.KEYCODE_BACK) {
      val wv = webViewRef
      if (wv != null) {
        wv.evaluateJavascript("window.__androidBack && window.__androidBack()", null)
        return true
      }
    }
    return super.onKeyDown(keyCode, event)
  }

  private fun handleShareIntent(intent: Intent) {
    val uri = when (intent.action) {
      Intent.ACTION_VIEW -> intent.data
      Intent.ACTION_SEND -> streamUri(intent)
      else -> null
    } ?: return

    val displayName = queryDisplayName(uri) ?: uri.lastPathSegment ?: "shared.epub"
    val mimeType = intent.type ?: contentResolver.getType(uri)
    val isEpub = displayName.endsWith(".epub", ignoreCase = true) || mimeType == "application/epub+zip"
    if (!isEpub) return

    Thread {
      try {
        val pendingDir = File(cacheDir, "mobile-share-in/pending").apply { mkdirs() }
        val baseName = displayName
          .substringBeforeLast('.')
          .replace(Regex("[^A-Za-z0-9._\\-\\u4e00-\\u9fff]"), "_")
          .ifBlank { "shared" }
        val target = File(pendingDir, "${UUID.randomUUID()}-$baseName.epub")
        contentResolver.openInputStream(uri).use { input ->
          requireNotNull(input) { "Share-In URI 不可读" }
          FileOutputStream(target).use { output -> input.copyTo(output) }
        }
        runOnUiThread {
          webViewRef?.evaluateJavascript(
            "window.__mobileEpubIntentReady && window.__mobileEpubIntentReady()",
            null,
          )
        }
      } catch (error: Exception) {
        Log.e("MainActivity", "EPUB Share-In 拷贝失败", error)
      }
    }.start()
  }

  @Suppress("DEPRECATION")
  private fun streamUri(intent: Intent): Uri? {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    } else {
      intent.getParcelableExtra(Intent.EXTRA_STREAM)
    }
  }

  private fun queryDisplayName(uri: Uri): String? {
    if (uri.scheme != "content") return null
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null).use { cursor ->
      if (cursor == null || !cursor.moveToFirst()) return null
      val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
      return if (index >= 0) cursor.getString(index) else null
    }
  }
}
