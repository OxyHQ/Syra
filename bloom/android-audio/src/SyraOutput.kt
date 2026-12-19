package fm.syra.probe

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.*
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import java.util.concurrent.Executor

/** A controller and a UI mirror only. The service owns the player and its media session. */
class SyraOutput(context: Context, private val onIndex: (Int) -> Unit, private val failed: () -> Unit) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val executor = Executor { main.post(it) }
    private var request: ListenableFuture<MediaController>? = null
    private var control: MediaController? = null
    private var selection: Int? = null
    private var position: Long? = null
    private var wanted = false
    private var closed = false

    var currentTime by mutableStateOf(0.0)
        private set
    var duration by mutableStateOf(0.0)
        private set
    var isPlaying by mutableStateOf(false)
        private set

    init { check(app.packageName == LocalShow.packageId) }

    private val sample = object : Runnable {
        override fun run() {
            val c = control ?: return
            if (closed) return
            val id = c.currentMediaItem?.mediaId?.toIntOrNull()
            if (id != null && id in LocalShow.titles.indices) onIndex(id)
            duration = c.duration.coerceAtLeast(0L) / 1000.0
            currentTime = c.currentPosition.coerceAtLeast(0L) / 1000.0
            isPlaying = c.isPlaying
            if (c.playerError != null) {
                failed()
                return
            }
            if (c.isPlaying) main.postDelayed(this, 500)
        }
    }
    private val events = object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            main.removeCallbacks(sample)
            sample.run()
        }
    }

    fun select(index: Int) {
        require(index in LocalShow.titles.indices && !closed)
        selection = index
        position = 0L
    }

    fun seek(to: Double) {
        if (!to.isFinite() || closed) return
        position = (to.coerceIn(0.0, 30.0) * 1000).toLong()
        if (selection == null) flushSeek()
    }

    private fun flushSeek() {
        val c = control ?: return
        val idx = selection
        if (idx != null) c.seekTo(idx, position ?: 0L) else position?.let { c.seekTo(it) }
        selection = null
        position = null
    }

    fun play() {
        if (closed) return
        wanted = true
        if (control != null) {
            start()
            return
        }
        if (request != null) return
        val token = SessionToken(app, ComponentName(app, SyraAudioService::class.java))
        val future = MediaController.Builder(app, token)
            .setApplicationLooper(Looper.getMainLooper())
            .setListener(object : MediaController.Listener {
                override fun onDisconnected(controller: MediaController) {
                    if (control === controller && !closed) {
                        main.removeCallbacks(sample)
                        control = null
                        request = null
                        isPlaying = false
                        failed()
                    }
                }
            }).buildAsync()
        request = future
        future.addListener({
            if (closed || request !== future) return@addListener
            val c = try { future.get() } catch (error: Exception) {
                request = null
                failed()
                return@addListener
            }
            control = c
            c.addListener(events)
            if (wanted) start()
        }, executor)
    }

    private fun start() {
        val c = control ?: return
        flushSeek()
        if (c.playbackState == Player.STATE_IDLE) c.prepare()
        if (c.playbackState == Player.STATE_ENDED) c.seekTo(0L)
        c.play()
    }

    fun pause() {
        wanted = false
        control?.pause()
    }

    // The caller invokes this at the account reset boundary, never on Home or rotation.
    fun close() {
        if (closed) return
        closed = true
        main.removeCallbacks(sample)
        control?.removeListener(events)
        control?.stop()
        request?.let { MediaController.releaseFuture(it) }
        request = null
        control = null
        app.stopService(Intent(app, SyraAudioService::class.java))
    }
}
