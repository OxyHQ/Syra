# Android guest fixtures

Use the **Android guest fixtures** workflow for a local listening check. The standard development packages built by **Bloom clients** can use the public API. A Gradle debug variant and a `.dev` suffix do not select the API. In the two APKs from commit 664e628 the session constructor loads `https://api.syra.fm/api` from DEX. The CLI's standalone [native generation](https://github.com/OxyHQ/Bloom/blob/d62ea67/compiler/crates/bloomc/src/standalone.rs#L30-L84) and [Gradle packaging](https://github.com/OxyHQ/Bloom/blob/d62ea67/compiler/crates/bloomc/src/standalone.rs#L372-L391) are separate steps.

The fixture workflow builds disposable, debug-signed packages from temporary copies, checks the generated Kotlin and the APK's DEX, and stores them as Actions artifacts for three days. The API points only to `http://localhost:14120/api`. The cleartext exception covers only localhost. The apps have distinct identifiers and URL schemes and claim no public app links. The original manifests and normal build outputs stay untouched.

| Package | APK | What to test |
| --- | --- | --- |
| `fm.syra.app.fixture.dev` | Syra-fixture.apk | Browse, search, podcast playback and skipping |
| `fm.syra.studio.fixture.dev` | SyraStudio-fixture.apk | Guest startup and sign-in gate |

CI installs the archived APK on a fresh x86_64 Android 35 emulator with Wi-Fi and mobile data off. It runs the same server over ADB reverse. The smoke script is for that isolated CI emulator only. The manual steps below also work on ARM64.

## Run on a clean test device

Use a disposable Android 26 or newer ARM64 or x86_64 emulator with no accounts or Oxy identity provider. Keep external networking off and use USB debugging or the emulator's local ADB connection. The Oxy SDK remains intact. Never log in, enter credentials or use real uploads. This fixture serves only a read-only Syra catalogue, two generated tones and byte ranges. It rejects account headers, cookies and writes.

Download the two artifacts for the same commit. Extract into separate directories. Both include the same server. Verify each archive's contents in its own directory with `sha256sum -c SHA256SUMS`. In one directory, run the server with Bun from the project toolchain.

```sh
bun android-fixture-server.mjs
```

From a second terminal in the parent directory, assuming the two extracted folders are named `listener` and `studio`, run the following commands. Set ANDROID_SERIAL to the clean emulator shown by `adb devices`. ADB reverse maps this device's localhost port to the loopback server on the host. Keep the existing mapping if another tool owns the port.

```sh
adb devices
export ANDROID_SERIAL=emulator-5554
curl -fsS http://127.0.0.1:14120/api/podcasts
adb reverse --no-rebind tcp:14120 tcp:14120
adb reverse --list
adb install listener/Syra-fixture.apk
adb install studio/SyraStudio-fixture.apk
adb shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n fm.syra.app.fixture.dev/fm.syra.app.fixture.MainActivity
```

Search for **Forest** and open **Forest Rain**. The music should require an account. Close the prompt. Open Podcasts, Local radio and First tone. Navigate Home, pause, resume, then tap Next. Check for a higher note and the title Second tone. Confirm the playhead moves. Press the device Home key and reopen Syra. [Bloom's Android media lifecycle](https://github.com/OxyHQ/Bloom/blob/d62ea67/runtime/android/so/oxy/bloom/ui/MediaLifecycle.kt#L1-L17) pauses audible players in the background. Check that the player is still present and press Play to resume. Continuous background audio remains a separate product gap. Open Studio and check that it asks for sign-in.

```sh
adb shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n fm.syra.studio.fixture.dev/fm.syra.studio.fixture.MainActivity
```

Remove only the mapping created above with `adb reverse --remove tcp:14120` and stop Bun. Use a fresh emulator for another build because CI debug keys are disposable.

## Reproduce from the repository

Use the same SDK, JDK and Gradle versions as the fixture workflow. Only the new commands use the fixture override. Pass `--generate` as the last argument of either build to check the generated Kotlin and network policy without Gradle. Full builds write to each app's `.bloom/dist/fixture` directory.

```sh
bun run setup:bloom
bun test bloom/scripts/android-fixture.test.mjs
bun bloom/scripts/android-fixture.mjs listener
bun bloom/scripts/android-fixture.mjs studio
bun bloom/scripts/android-fixture-server.mjs
```
