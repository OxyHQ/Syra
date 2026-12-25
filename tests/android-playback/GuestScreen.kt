package fm.syra.session

import android.app.Activity
import android.app.Instrumentation
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.view.WindowInsets
import android.view.accessibility.AccessibilityNodeInfo
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

/** Inspect only the signed-out launcher on our fresh offline emulator. Drive the
 * same Compose controls a user touches. Never inject a route or a media item. */
internal class GuestScreen(private val runner: Instrumentation, private val activity: Activity) {
    private val ui = runner.uiAutomation
    private val tabs = listOf("Home", "Search", "Live", "Podcasts", "Library")
    private val time = Regex("""(\d+):(\d\d)\s*/\s*(\d+):(\d\d)""")
    private data class Node(val label: String, val box: Rect, val clickable: Boolean, val described: Boolean)

    private fun report(message: String) {
        runner.sendStatus(1, Bundle().apply { putString("screen", message) })
    }

    private fun snapshot(): List<Node> {
        val all = mutableListOf<Node>()
        fun visit(node: AccessibilityNodeInfo) {
            val box = Rect().also { node.getBoundsInScreen(it) }
            if (node.isVisibleToUser && !box.isEmpty) {
                for (text in listOfNotNull(node.contentDescription, node.text)) {
                    if (text.isNotBlank()) all.add(Node(text.toString().trim(), box, node.isClickable, text == node.contentDescription))
                }
            }
            for (i in 0 until node.childCount) node.getChild(i)?.let { visit(it) }
        }
        val root = ui.rootInActiveWindow ?: return emptyList()
        if (root.packageName.toString() in listOf("fm.syra.app.dev", "fm.syra.app")) visit(root)
        return all
    }

    private fun capture(name: String) {
        val bitmap = checkNotNull(ui.takeScreenshot())
        try {
            File(activity.cacheDir, "guest-$name.png").outputStream().use {
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        } finally {
            bitmap.recycle()
        }
    }

    private suspend fun screen(label: String, ready: (List<Node>) -> Boolean): List<Node> {
        report("await $label")
        var nodes = emptyList<Node>()
        try {
            withTimeout(18000L) {
                do {
                    delay(250)
                    nodes = snapshot()
                } while (!ready(nodes))
            }
        } catch (error: Exception) {
            report("missing $label, visible " + nodes.map { it.label + " " + it.box }.distinct().joinToString(" | ").take(640))
            capture("failure")
            throw error
        }
        return nodes
    }

    private suspend fun tap(label: String, tab: Boolean = false) {
        // Covers.bloom also renders an identically named static caption.
        // Wait for the square MediaCard, even if its caption is visible first.
        val cover = label == "Local radio"
        fun find(nodes: List<Node>) = nodes.filter {
            if (cover) it.label.contains(label) && (it.described || it.clickable) &&
                it.box.height() >= it.box.width() / 2
            else it.label == label
        }.maxWithOrNull(compareBy<Node>({ it.clickable }, { it.described }, { it.box.bottom }))
        if (!tab) delay(600)
        val matches = screen(label) { find(it) != null }
        val target = checkNotNull(find(matches)).box
        report("tap $label at $target")
        val command = "input tap ${target.centerX()} ${target.centerY()}"
        ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).use { it.readBytes() }
    }

    private suspend fun bar(name: String, nodes: List<Node>, labels: List<String> = tabs): Int {
        val navTop = withContext(Dispatchers.Main) {
            val metrics = activity.windowManager.currentWindowMetrics
            metrics.bounds.bottom - metrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.navigationBars()).bottom
        }
        val boxes = labels.map { tab -> nodes.filter { it.label == tab }.maxBy { it.box.bottom }.box }
        report("$name navTop=$navTop tabs=$boxes")
        capture(name)
        check(boxes.all { it.bottom <= navTop + 1 })
        check(boxes.zipWithNext().all { (left, right) -> left.centerX() < right.centerX() })
        return boxes.minOf { it.top }
    }

    private fun hasTabs(nodes: List<Node>) = tabs.all { name -> nodes.any { it.label == name } }

    suspend fun largeText() {
        val config = activity.resources.configuration
        check(config.fontScale == 2f && config.locales[0].language == "es")
        val labels = listOf("Inicio", "Buscar", "En directo", "Podcasts", "Biblioteca")
        val nodes = screen("Spanish large text tabs") { tree ->
            labels.all { name -> tree.any { it.label == name } } && tree.any { "Forest Rain" in it.label }
        }
        bar("locale-200", nodes, labels)
        report("Spanish 200% accessible names $labels")
    }

    suspend fun start() {
        val home = screen("Home with five tabs") { hasTabs(it) && it.any { n -> "Forest Rain" in n.label } }
        bar("01-home", home)
        tap("Podcasts", tab = true)
        screen("Podcasts") { it.any { n -> n.label.contains("Discover shows") } }
        tap("Local radio")
        val show = screen("episode list") { hasTabs(it) && it.any { n -> n.label == "Play First" } }
        bar("02-podcast", show)
        tap("Play First")
    }

    suspend fun readPlayer(name: String, title: String, paused: Boolean = false): Int {
        val button = if (paused) "Play" else "Pause"
        val nodes = screen(name) {
            hasTabs(it) && it.any { n -> n.label == button } &&
                it.any { n -> n.label.startsWith(title) } && it.any { n -> time.containsMatchIn(n.label) }
        }
        val top = bar(name, nodes)
        val control = nodes.last { it.label == button }
        val clock = nodes.last { time.containsMatchIn(it.label) }
        check(control.box.bottom <= top + 1 && clock.box.bottom <= top + 1)
        val m = checkNotNull(time.find(clock.label)).groupValues
        val seconds = m[1].toInt() * 60 + m[2].toInt()
        report("$name $title $button elapsed=$seconds control=${control.box} clock=${clock.box}")
        return seconds
    }

    suspend fun visitLibrary() {
        tap("Library", tab = true)
        screen("Library guest gate") { it.any { n -> "Sign in with your Oxy account" in n.label } }
    }

    suspend fun visitHome() {
        tap("Home", tab = true)
        screen("Home catalogue") { it.any { n -> "Forest Rain" in n.label } }
    }

    suspend fun resume() = tap("Play")
}
