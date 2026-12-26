# Android release

Publish signed release APKs on the maintainer's private Apps page in Fleet, not through an iTransfer share. The publish command and its address are in the maintainer's Fleet skill and stay out of this public repository.

1. Build from `android/` with `./gradlew :app:assembleRelease`. Use the persistent iTransfer signing key so both testers can install updates in place. Increment `versionCode` for a new build. [Signing setup](README.md#sign-sideload-builds)
2. Verify `app/build/outputs/apk/release/app-release.apk` with the Android SDK's `apksigner verify`. Copy it to `artifacts/iTransfer-<versionName>.apk`.
3. Publish that APK with a short note on what is new. Fleet reads the package name, version and certificate from the APK and refuses a build that is debuggable, signed with another key or not newer than the published one.
4. Download the APK from the address in the reply and compare its SHA-256 with the local artifact.
5. Tell the user which version is on the Apps page.
