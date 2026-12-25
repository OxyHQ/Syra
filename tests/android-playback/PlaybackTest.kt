package fm.syra.session

import android.app.Activity
import android.app.Instrumentation
import android.content.ComponentName
import android.content.pm.ServiceInfo
import android.os.Bundle
import android.os.ParcelFileDescriptor
import bloom.syra.syra.Playback__shared
import bloom.syra.syra.syra
import bloom.syra.syrakit.Kind
import bloom.syra.syrakit.savedQueue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import so.oxy.bloom.std.HTTPClient
import so.oxy.bloom.std.HTTPMethod
import so.oxy.bloom.std.JSONValue__self
import so.oxy.bloom.std.bloomJsonRead

/** Lives in the instrumentation APK only. No activity, bridge or fake session in Syra. */
class PlaybackTest : Instrumentation() {
    private val player get() = Playback__shared
    private val app = "fm.syra.app.dev"
    private val output = StringBuilder()
    private var stage = "startup"
        set(value) {
            field = value
            sendStatus(1, Bundle().apply { putString("stage", value) })
        }

    private var checkLargeText = false

    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        checkLargeText = arguments?.getString("largeText") == "true"
        start()
    }

    override fun onStart() {
        try {
            check(targetContext.packageName == app)
            check(shell("getprop ro.kernel.qemu").trim() == "1")
            check(shell("settings get global airplane_mode_on").trim() == "1")
            check(shell("settings get global wifi_on").trim() == "0")
            stage = "listener launcher"
            val launch = requireNotNull(targetContext.packageManager.getLaunchIntentForPackage(app))
            val screen = GuestScreen(this, startActivitySync(launch))
            if (checkLargeText) {
                stage = "large Spanish navigation"
                runBlocking { screen.largeText() }
                finish(Activity.RESULT_OK, Bundle().apply { putString("stream", "PASS Spanish large text") })
                return
            }
            val info = targetContext.packageManager.getServiceInfo(
                ComponentName(app, "so.oxy.bloom.std.SyraAudioService"), 0)
            check(!info.exported && info.foregroundServiceType == ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            runBlocking { withTimeout(270000L) { exercise(screen) } }
            finish(Activity.RESULT_OK, Bundle().apply { putString("stream", output.toString() + "PASS Syra Android playback") })
        } catch (failure: Throwable) {
            val reason = failure.javaClass.simpleName
            val where = failure.stackTrace.firstOrNull { it.className.startsWith("fm.syra.session") }
            finish(Activity.RESULT_CANCELED, Bundle().apply {
                putString("stream", output.toString() + "Failed at $stage: $reason $where")
            })
        }
    }

    private fun shell(command: String): String =
        ParcelFileDescriptor.AutoCloseInputStream(uiAutomation.executeShellCommand(command))
            .bufferedReader().use { it.readText() }

    private fun dispatch(action: String) { shell("cmd media_session dispatch $action") }

    private suspend fun waitFor(label: String, predicate: () -> Boolean) {
        stage = label
        withTimeout(18000L) {
            while (!withContext(Dispatchers.Main) { predicate() }) delay(150)
        }
    }

    private suspend fun playing(label: String, index: Long, after: Double = 0.75): Double {
        waitFor(label) {
            val active = player.player
            player.index == index && active != null && active.isPlaying && active.currentTime > after
        }
        val seconds = withContext(Dispatchers.Main) { checkNotNull(player.player).currentTime }
        val sessions = shell("dumpsys media_session").split(Regex("(?m)^\\s*package=")).drop(1)
            .filter { Regex("(?m)^\\s*active=true\\s*$").containsMatchIn(it) }
        check(sessions.size == 1 && sessions.single().startsWith(app))
        val result = "$label index=$index seconds=$seconds"
        sendStatus(1, Bundle().apply { putString("observed", result) })
        output.appendLine(result)
        return seconds
    }

    private suspend fun adopt(who: String) = withContext(Dispatchers.Main) {
        val data = HTTPClient(syra.base).get("test/$who", JSONValue__self)
        val token = bloomJsonRead(data, "nonce") as String
        syra.account.session.adoptDeviceAccount(who, who, token, null)
    }

    private suspend fun exercise(screen: GuestScreen) = kotlinx.coroutines.coroutineScope {
        waitFor("account boot") { syra.account.session.isAuthResolved }
        check(syra.base.absoluteString.trimEnd('/') == "http://localhost:14120/api")
        stage = "guest UI"
        screen.start()
        val first = playing("guest", 0L, 0.75)
        val guestQueue = withContext(Dispatchers.Main) { player.items.map { it.title } }
        check(guestQueue == listOf("First", "Second", "Third"))
        val episodeClock = screen.readPlayer("03-playing", "First")
        screen.visitLibrary()
        playing("Library", 0L, first + 1.5)
        val libraryClock = screen.readPlayer("04-library", "First")
        screen.visitHome()
        val appHome = playing("Home tab", 0L, libraryClock + 2.0)
        val homeClock = screen.readPlayer("05-home-player", "First")
        check(episodeClock <= libraryClock && libraryClock < homeClock)
        shell("input keyevent KEYCODE_HOME")
        val home = playing("Android Home", 0L, appHome + 1.5)
        check(!shell("dumpsys window").lineSequence().any { it.contains("mCurrentFocus=") && it.contains(app) })
        check(Regex("isForeground=true|foregroundId=[1-9]").containsMatchIn(shell("dumpsys activity services $app")))
        shell("input keyevent KEYCODE_SLEEP")
        val position: Double
        try {
            val sleeping = Regex("mWakefulness=(Asleep|Dozing)")
            delay(1300)
            check(sleeping.containsMatchIn(shell("dumpsys power")))
            val start = android.os.SystemClock.elapsedRealtime()
            delay(30000)
            val duration = android.os.SystemClock.elapsedRealtime() - start
            check(duration >= 30000 && sleeping.containsMatchIn(shell("dumpsys power")))
            playing("asleep ${duration}ms", 0L, home + 29.0)
            dispatch("pause")
            waitFor("system pause") { player.player?.isPlaying == false }
            val paused = withContext(Dispatchers.Main) { checkNotNull(player.player).currentTime }
            delay(1000)
            check(withContext(Dispatchers.Main) { checkNotNull(player.player).currentTime } == paused)
            dispatch("play")
            playing("system resume", 0L, paused + 1)
            dispatch("next")
            val hls = playing("system Next HLS", 1L)
            playing("locked HLS", 1L, hls + 3)
            check(Regex("mWakefulness=(Asleep|Dozing)").containsMatchIn(shell("dumpsys power")))
            dispatch("pause")
            waitFor("lock pause") { player.player?.isPlaying == false }
            position = withContext(Dispatchers.Main) { checkNotNull(player.player).currentTime }
        } finally {
            shell("input keyevent KEYCODE_WAKEUP")
            shell("wm dismiss-keyguard")
        }
        stage = "return"
        shell("am start -W -n $app/fm.syra.app.MainActivity")
        delay(1000)
        withContext(Dispatchers.Main) {
            check(player.index == 1L && checkNotNull(player.player).currentTime == position)
            check(player.items.map { it.title } == guestQueue && player.order == listOf(0L, 1L, 2L))
            check(player.cursor == 1L && player.hasNext)
        }
        val returned = screen.readPlayer("06-return", "Second", paused = true)
        check(returned == position.toInt())
        screen.resume()
        playing("return at $position", 1L, position + 1)
        check(screen.readPlayer("07-resumed", "Second") > returned)
        withContext(Dispatchers.Main) { player.toggle() }

        stage = "synthetic account A"
        adopt("first")
        waitFor("guest teardown") { player.player == null }
        val queue = withContext(Dispatchers.Main) {
            val json = syra.client().get("queue", JSONValue__self)
            checkNotNull(savedQueue(json, syra.base))
        }
        withContext(Dispatchers.Main) { player.play(queue.items, queue.current, fromQueue = true) }
        playing("expired URL renewed", 2L)
        waitFor("save index") { !player.queuePending }
        withContext(Dispatchers.Main) {
            val moved = checkNotNull(queue.edit(2L, 1L))
            syra.client().send(HTTPMethod.put, "queue", json = moved.replacement())
            val running = player.player
            player.acceptEdit(queue, moved)
            check(player.index == 1L && player.player === running)
        }
        dispatch("next")
        playing("system Next after duplicate edit", 2L)
        waitFor("upload cursor") { !player.queuePending && player.current?.kind == Kind.upload }
        // Use a fixed permutation to ensure system Next follows order rather than index + 1.
        withContext(Dispatchers.Main) {
            player.shuffle = true
            player.order = listOf(2L, 0L, 1L)
        }
        dispatch("next")
        playing("shuffled system Next", 0L)
        waitFor("song cursor") { !player.queuePending }
        stage = "in-flight resolution"
        val pending = launch(Dispatchers.Main) { player.play(player.items, 1L) }
        waitFor("pending song") { player.resolving }
        withContext(Dispatchers.Main) { HTTPClient(syra.base).get("test/held", JSONValue__self) }
        adopt("second")
        waitFor("account teardown") { player.player == null && player.items.isEmpty() }
        withContext(Dispatchers.Main) { syra.client().get("test/release", JSONValue__self) }
        pending.join()
        delay(1800)
        check(withContext(Dispatchers.Main) { player.player == null && player.items.isEmpty() })
        stage = "service shutdown"
        check(!Regex("isForeground=true|foregroundId=[1-9]").containsMatchIn(shell("dumpsys activity services $app")))
        check(!Regex("(?m)^\\s*active=true\\s*$").containsMatchIn(shell("dumpsys media_session")))
        output.appendLine("PASS delayed A discarded after B")
    }
}
