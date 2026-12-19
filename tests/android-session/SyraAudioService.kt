package so.oxy.bloom.std

import android.app.PendingIntent
import android.content.ComponentName
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaController
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import java.util.concurrent.Executor

private const val ID = "fm.syra.app.sessiontest.dev"
private typealias Event = (String, Double, Double, Boolean) -> Unit
private class Request(val media: MediaItem, var ms: Long, val event: Event, var play: Boolean = true)

// This bridge has no playlist. It only holds the most recent Syra-authorized selection,
// invalidated synchronously at account reset, including during a pending bind.
private object Output {
    var current: Request? = null
    var service: SyraAudioService? = null
    var binding: ListenableFuture<MediaController>? = null
    val handler = Handler(Looper.getMainLooper())

    fun connect() {
        val context = BloomPlatform.context
        check(context.packageName == ID)
        if (binding != null) {
            service?.replace()
            return
        }
        val token = SessionToken(context, ComponentName(context, SyraAudioService::class.java))
        val pending = MediaController.Builder(context, token).buildAsync()
        binding = pending
        pending.addListener({
            if (binding === pending) {
                try {
                    pending.get()
                    checkNotNull(service).replace()
                } catch (e: Exception) {
                    Log.e("SyraAudio", "bind failed: " + e.javaClass.simpleName)
                    val old = current
                    stop()
                    old?.event?.invoke("error", 0.0, 0.0, false)
                }
            }
        }, Executor { handler.post(it) })
    }

    fun stop() {
        current = null
        service?.clear()
        val previous = binding
        binding = null
        previous?.let { MediaController.releaseFuture(it) }
    }
}

internal fun syraListen(url: String, title: String, artist: String, start: Double, event: Event) {
    check(Looper.myLooper() == Looper.getMainLooper())
    val uri = Uri.parse(url)
    // Restriction for this isolated test source only.
    check(uri.scheme == "http" && uri.host == "localhost" && uri.port == 14120)
    val metadata = MediaMetadata.Builder().setTitle(title).setArtist(artist).build()
    val item = MediaItem.Builder().setUri(uri).setMediaId(title).setMediaMetadata(metadata).build()
    Output.current = Request(item, (start * 1000).toLong(), event)
    Output.connect()
}

internal fun syraAction(action: String, position: Double) {
    check(Looper.myLooper() == Looper.getMainLooper())
    val request = Output.current ?: return
    when (action) {
        "stop" -> Output.stop()
        "seek" -> {
            request.ms = (position * 1000).toLong()
            Output.service?.seek(request.ms)
        }
        "play", "pause" -> {
            request.play = action == "play"
            Output.service?.toggle(request.play)
        }
    }
}

class SyraAudioService : MediaSessionService() {
    private companion object { var creations = 0 }
    private val instance = ++creations
    private lateinit var engine: ExoPlayer
    private var owned: MediaSession? = null
    private var selection: Request? = null
    private val pulse = Runnable { sample() }

    private fun emit(action: String) {
        val item = selection ?: return
        if (item !== Output.current) return
        item.event(action, engine.currentPosition / 1000.0, engine.duration.coerceAtLeast(0) / 1000.0, engine.isPlaying)
    }

    private fun sample() {
        Output.handler.removeCallbacks(pulse)
        if (selection == null) return
        val state = if (engine.isPlaying) "PLAYING" else "STOPPED"
        Log.i("SyraAudio", "instance=$instance title=${engine.currentMediaItem?.mediaId} state=$state ms=${engine.currentPosition}")
        emit("clock")
        if (engine.isPlaying) Output.handler.postDelayed(pulse, 400)
    }

    internal fun replace() {
        val item = Output.current ?: return
        if (selection === item) return
        selection = null
        engine.setMediaItem(item.media, item.ms)
        selection = item
        engine.prepare()
        engine.playWhenReady = item.play
    }

    internal fun toggle(play: Boolean) { engine.playWhenReady = play }
    internal fun seek(ms: Long) { engine.seekTo(ms) }

    internal fun clear() {
        selection = null
        Output.handler.removeCallbacks(pulse)
        engine.stop()
        engine.clearMediaItems()
        Log.i("SyraAudio", "Output cleared")
        stopSelf()
    }

    override fun onCreate() {
        super.onCreate()
        check(packageName == ID)
        val info = packageManager.getServiceInfo(ComponentName(this, SyraAudioService::class.java), 0)
        check(!info.exported)
        if (android.os.Build.VERSION.SDK_INT >= 29) {
            check(info.foregroundServiceType == android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            Log.i("SyraAudio", "Private installed service type=" + info.foregroundServiceType)
        }
        val audio = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build()
        engine = ExoPlayer.Builder(this).setAudioAttributes(audio, true)
            .setHandleAudioBecomingNoisy(true).setWakeMode(C.WAKE_MODE_NETWORK).build()
        val commands = object : ForwardingPlayer(engine) {
            override fun getAvailableCommands(): Player.Commands = super.getAvailableCommands()
                .buildUpon().add(Player.COMMAND_SEEK_TO_NEXT).add(Player.COMMAND_SEEK_TO_PREVIOUS).build()
            override fun isCommandAvailable(command: Int) = availableCommands.contains(command)
            override fun seekToNext() { emit("next") }
            override fun seekToPrevious() { emit("previous") }
        }
        val callback = object : MediaSession.Callback {
            override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
                if (!allowed(controller)) return MediaSession.ConnectionResult.reject()
                val controls = MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
                    .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS).remove(Player.COMMAND_SET_MEDIA_ITEM)
                    .remove(Player.COMMAND_SET_SHUFFLE_MODE).remove(Player.COMMAND_SET_REPEAT_MODE).build()
                return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                    .setAvailablePlayerCommands(controls).build()
            }
        }
        val builder = MediaSession.Builder(this, commands).setId("syra-test").setCallback(callback)
        packageManager.getLaunchIntentForPackage(packageName)?.let {
            builder.setSessionActivity(PendingIntent.getActivity(this, 0, it,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        }
        owned = builder.build()
        Output.service = this
        Log.i("SyraAudio", "Session created")
        engine.addListener(object : Player.Listener {
            override fun onEvents(player: Player, events: Player.Events) { sample() }
            override fun onPlayerError(error: PlaybackException) { emit("error") }
            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) emit("ended")
            }
        })
    }

    private fun allowed(c: MediaSession.ControllerInfo) = c.uid == Process.myUid() || c.isTrusted
    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? =
        if (allowed(controllerInfo)) owned else null

    override fun onDestroy() {
        Output.handler.removeCallbacks(pulse)
        if (Output.service === this) Output.service = null
        selection = null
        owned?.release()
        engine.release()
        Log.i("SyraAudio", "Session released")
        super.onDestroy()
    }
}
