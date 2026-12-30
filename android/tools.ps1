# Fetches what builds the app: a JDK and Google's Android SDK, into %USERPROFILE%\Android.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File android\tools.ps1
#
# The SDK comes under Google's terms, which are for a person to accept, so it is run by hand. About
# 0.5 GB, and with -Emulator another 2.4 GB for a phone to try the app on.
param([switch]$Emulator, [string]$Into = "$env:USERPROFILE\Android")
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # with it Windows PowerShell downloads at a crawl

$jdk = @{
  Url = 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip'
  Hash = 'bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2'; By = 'SHA256'
}
$sdk = @{  # Google publishes no SHA-256 of it
  Url = 'https://dl.google.com/android/repository/commandlinetools-win-17093898_latest.zip'
  Hash = '967ec3b35648fec8bb5720e2745b04073767a1ce'; By = 'SHA1'
}

function Get-Unpacked($what, $to) {
  if (Test-Path $to) { return }
  $zip = "$to.zip"; $new = "$to.new"
  Write-Host "Fetching $($what.Url)"
  Invoke-WebRequest -UseBasicParsing $what.Url -OutFile $zip
  if ((Get-FileHash $zip -Algorithm $what.By).Hash -ne $what.Hash) { throw "$zip is not the file that was expected" }
  if (Test-Path $new) { Remove-Item -Recurse -Force $new }
  Expand-Archive $zip $new
  Move-Item (Get-ChildItem $new -Directory)[0].FullName $to  # each holds one folder
  Remove-Item -Recurse -Force $new, $zip
}

Write-Host "The Android SDK comes under Google's terms: https://developer.android.com/studio/terms"
if ((Read-Host 'Do you accept them? (y/n)') -ne 'y') { throw 'The terms were not accepted, so nothing was fetched.' }

New-Item -ItemType Directory -Force "$Into\sdk\cmdline-tools" | Out-Null
Get-Unpacked $jdk "$Into\jdk"
Get-Unpacked $sdk "$Into\sdk\cmdline-tools\latest"

$packages = 'platforms/android-36', 'build-tools/36.0.0'
if ($Emulator) { $packages += 'platform-tools', 'emulator', 'system-images/android-36/google_apis/x86_64' }
& "$Into\sdk\cmdline-tools\latest\bin\android.exe" --no-metrics "--sdk=$Into\sdk" sdk install @packages
if ($LASTEXITCODE) { throw 'The SDK was not installed.' }
Write-Host "`nDone: $Into"
