package fm.syra.probe

object LocalShow {
    const val packageId = "fm.syra.app.fixture.background.dev"
    val titles = listOf("First tone", "Second tone")
    fun uri(index: Int): String {
        require(index in titles.indices)
        val name = if (index == 0) "0.wav" else "1.m3u8"
        return "http://localhost:14120/audio/$name"
    }
    fun accepts(queue: List<String?>, selected: Int, target: String): Boolean =
        selected in titles.indices && queue == titles.indices.map(::uri) && target == uri(selected)
}
