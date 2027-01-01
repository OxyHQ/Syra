package so.oxy.bloom.std

// Android recreates the activity on font-scale changes. Read the current
// configuration when rendering the tabs, without overriding the user's scale.
internal fun syraLargeText(): Boolean = BloomPlatform.context.resources.configuration.fontScale > 1f
