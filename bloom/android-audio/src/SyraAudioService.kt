package fm.syra.probe

import android.app.PendingIntent
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/** Disposable native probe. There is deliberately no general URL or account input. */
class SyraAudioService : MediaSessionService() {
    // The service is created on the main thread. Include the ordinal in each
    // sample so a rotated log buffer cannot hide a second player on return.
    private companion object { var creations = 0 }
    private val instance = ++creations
    private var owned: MediaSession? = null

    // Measure ExoPlayer itself. Android's platform PlaybackState position is a
    // snapshot, so it can stay constant until the next pause or track change.
    private val handler = Handler(Looper.getMainLooper())
    private val sample = object : Runnable {
        override fun run() {
            val player = owned?.player ?: return
            val state = if (player.isPlaying) "PLAYING" else "STOPPED"
            Log.i("SyraAudio", "instance=$instance id=${player.currentMediaItem?.mediaId} state=$state ms=${player.currentPosition}")
            if (player.isPlaying) handler.postDelayed(this, 500)
        }
    }

    override fun onCreate() {
        super.onCreate()
        check(packageName == LocalShow.packageId)
        val audio = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build()
        val output = ExoPlayer.Builder(this)
            .setAudioAttributes(audio, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        try {
            output.setMediaItems(LocalShow.titles.mapIndexed { index, title ->
                val meta = MediaMetadata.Builder().setTitle(title).setArtist("Local radio").build()
                MediaItem.Builder().setMediaId(index.toString()).setUri(LocalShow.uri(index))
                    .setMediaMetadata(meta).build()
            })
            val callback = object : MediaSession.Callback {
                override fun onConnect(
                    session: MediaSession, controller: MediaSession.ControllerInfo
                ): MediaSession.ConnectionResult {
                    if (!allowed(controller)) return MediaSession.ConnectionResult.reject()
                    val controls = MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS
                        .buildUpon()
                        .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS)
                        .remove(Player.COMMAND_SET_MEDIA_ITEM)
                        .remove(Player.COMMAND_SET_SHUFFLE_MODE)
                        .remove(Player.COMMAND_SET_REPEAT_MODE)
                        .build()
                    return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                        .setAvailablePlayerCommands(controls).build()
                }
            }
            val builder = MediaSession.Builder(this, output).setId("syra-local").setCallback(callback)
            packageManager.getLaunchIntentForPackage(packageName)?.let { intent ->
                builder.setSessionActivity(PendingIntent.getActivity(
                    this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                ))
            }
            owned = builder.build()
            Log.i("SyraAudio", "Session created")
            output.addListener(object : Player.Listener {
                override fun onEvents(player: Player, events: Player.Events) {
                    handler.removeCallbacks(sample)
                    sample.run()
                }
            })
        } catch (failure: Throwable) {
            output.release()
            throw failure
        }
    }

    private fun allowed(c: MediaSession.ControllerInfo) =
        c.uid == Process.myUid() || c.isTrusted

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? =
        if (allowed(controllerInfo)) owned else null

    override fun onDestroy() {
        handler.removeCallbacks(sample)
        Log.i("SyraAudio", "Session released")
        owned?.let {
            it.player.release()
            it.release()
        }
        owned = null
        super.onDestroy()
    }
}
