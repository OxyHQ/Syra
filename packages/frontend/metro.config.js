const { createOxyMetroConfig } = require('@oxy.so/app-preset/metro');

const config = createOxyMetroConfig(__dirname, {
  sharedTypesPackage: '@syra/shared-types',
  // A React Native Text that names no family keeps the platform face (react-native-web's
  // system stack, Roboto, San Francisco), as Syra drew it on app-preset 6.7. app-preset 6.9's
  // base face (Inter) would change every raw text; adopting it is a design decision of its own.
  baseFont: false,
  // Build-output source maps next to sources would otherwise be resolvable.
  extraBlockList: [/\.(js|jsx|mjs|cjs|ts|tsx|css)\.map$/],
});

// External JavaScript bundles are UTF-8; keep translated text instead of expanding
// every non-ASCII character into a six-byte Unicode escape.
config.transformer.minifierConfig.output.ascii_only = false;
// Choose the shorter quote form for each string instead of preserving source
// quotes. Translations containing quoted speech otherwise ship needless escapes.
config.transformer.minifierConfig.output.quote_style = 0;
// Keep only the parentheses JavaScript syntax requires around immediate calls.
config.transformer.minifierConfig.output.wrap_iife = false;

// syra.fm draws MaterialCommunityIcons from the full family itself, so the SDK's live-rooms
// icons use it too: its one icon-set module (`live/icons/liveIconSet`, the 67-glyph subset an app
// without the family gets) resolves to `@expo/vector-icons/MaterialCommunityIcons`, and the app
// ships one glyph map and one font, not two. Same glyphs at the same code points.
const SDK_LIVE_ICON_SET =
  /[\\/]sdk[\\/](?:src|lib[\\/](?:module|commonjs))[\\/]live[\\/]icons[\\/]MaterialCommunityIcons\.(?:tsx|js)$/;
const upstreamResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = upstreamResolveRequest ?? context.resolveRequest;
  if (
    /^\.\/liveIconSet(?:\.js)?$/.test(moduleName) &&
    SDK_LIVE_ICON_SET.test(context.originModulePath)
  )
    return resolve(context, '@expo/vector-icons/MaterialCommunityIcons', platform);
  return resolve(context, moduleName, platform);
};

module.exports = config;
