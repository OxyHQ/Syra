package so.oxy.bloom.std

import android.net.Uri
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// The signed Content-Type and exact length must survive the transfer. Stream from
// the system picker and never forward the account credential to object storage.
internal suspend fun syraPutAudio(file: String, url: String, mime: String, size: Long): Boolean =
  withContext(Dispatchers.IO) {
    val source = Uri.parse(file)
    require(source.scheme == "content" && size > 0)
    val request = URL(url).openConnection() as HttpsURLConnection
    try {
      request.instanceFollowRedirects = false
      request.requestMethod = "PUT"
      request.connectTimeout = 30_000
      request.readTimeout = 300_000
      request.doOutput = true
      request.setRequestProperty("Content-Type", mime)
      request.setFixedLengthStreamingMode(size)
      val stream = requireNotNull(BloomPlatform.context.contentResolver.openInputStream(source))
      stream.use { input -> request.outputStream.use { output -> input.copyTo(output) } }
      request.responseCode in 200..299
    } finally {
      request.disconnect()
    }
  }
