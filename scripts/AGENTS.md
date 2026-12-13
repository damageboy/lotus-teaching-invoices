# Scripts

| File                             | Purpose                                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `android-apk.sh`                 | Android APK build/install/launch; boot polling retries transient adb failures. See change: native-fixes.             |
| `verify-android-release.test.ts` | Tests upgrade checks against SDK reports and rejected variants. See change: android-updater.                         |
| `verify-android-release.ts`      | `verifyAndroidRelease` checks APK signer, package, ABI, tag and increasing versionCode. See change: android-updater. |
