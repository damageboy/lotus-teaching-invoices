# Scripts

| File                             | Purpose                                                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `android-apk.sh`                 | Android APK build/install/launch; boot polling retries transient adb failures. See change: native-fixes.                                                      |
| `verify-android-release.test.ts` | Tests SDK 36/37 signer labels, certificate mismatches and invalid upgrades. See change: android-updater, sdk37-signer.                                        |
| `verify-android-release.ts`      | `verifyAndroidRelease` checks single pinned signer across SDK 36/37, package, ABI, tag and increasing versionCode. See change: android-updater, sdk37-signer. |
