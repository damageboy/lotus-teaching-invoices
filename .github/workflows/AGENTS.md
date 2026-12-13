# Workflows

| File                        | Purpose                                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `build-android-release.yml` | Signs ARM64 APK; gates tagged prereleases on verified upgrade from stable. See change: android-updater.                      |
| `build-macos.yml`           | Builds ARM64 app/DMG; publishes ARM64 archive/signature and `darwin-aarch64` updater entry. See change: arm64-default-build. |
