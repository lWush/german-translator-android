$ErrorActionPreference = "Stop"

$ProjectDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }

if ($env:ANDROID_TOOLCHAIN -and (Test-Path $env:ANDROID_TOOLCHAIN)) {
    $ToolchainDir = $env:ANDROID_TOOLCHAIN
    $JdkDir = Get-ChildItem -Path $ToolchainDir -Directory -Filter "jdk*" | Select-Object -First 1 -ExpandProperty FullName
    $SdkDir = "$ToolchainDir\sdk"
} elseif ($env:JAVA_HOME -and ($env:ANDROID_HOME -or $env:ANDROID_SDK_ROOT)) {
    $JdkDir = $env:JAVA_HOME
    $SdkDir = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { $env:ANDROID_SDK_ROOT }
} else {
    throw "Set `$env:ANDROID_TOOLCHAIN (containing jdk* and sdk\) or set `$env:JAVA_HOME + `$env:ANDROID_HOME before running build_apk.ps1."
}

$env:JAVA_HOME = $JdkDir
$env:PATH = "$JdkDir\bin;$SdkDir\cmdline-tools\latest\bin;$SdkDir\build-tools\34.0.0;$env:PATH"

$Aapt2 = "$SdkDir\build-tools\34.0.0\aapt2.exe"
$D8 = "$SdkDir\build-tools\34.0.0\d8.bat"
$Zipalign = "$SdkDir\build-tools\34.0.0\zipalign.exe"
$Apksigner = "$SdkDir\build-tools\34.0.0\apksigner.bat"
$AndroidJar = "$SdkDir\platforms\android-34\android.jar"
$Javac = "$JdkDir\bin\javac.exe"
$Jar = "$JdkDir\bin\jar.exe"
$Keytool = "$JdkDir\bin\keytool.exe"

Set-Location $ProjectDir

# Clean/create build directories
$BuildDir = "$ProjectDir\build"
if (Test-Path $BuildDir) { Remove-Item $BuildDir -Recurse -Force }
New-Item -ItemType Directory -Path "$BuildDir\compiled_res", "$BuildDir\gen", "$BuildDir\obj", "$BuildDir\dex" -Force | Out-Null

Write-Host "=== 1/7: Compiling Android Resources with aapt2 ==="
& $Aapt2 compile --dir "$ProjectDir\res" -o "$BuildDir\compiled_res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

Write-Host "=== 2/7: Linking Resources and Generating R.java ==="
& $Aapt2 link "$BuildDir\compiled_res.zip" -I $AndroidJar --manifest "$ProjectDir\AndroidManifest.xml" --java "$BuildDir\gen" -A "$ProjectDir\assets" -o "$BuildDir\unaligned.apk"
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "=== 3/7: Compiling Java Sources with javac ==="
$javaFiles = Get-ChildItem -Path "$ProjectDir\src", "$BuildDir\gen" -Filter "*.java" -Recurse | Select-Object -ExpandProperty FullName
& $Javac -encoding UTF-8 -source 1.8 -target 1.8 -cp $AndroidJar -d "$BuildDir\obj" $javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "=== 4/7: Converting Bytecode to classes.dex with d8 ==="
$classFiles = Get-ChildItem -Path "$BuildDir\obj" -Filter "*.class" -Recurse | Select-Object -ExpandProperty FullName
& $D8 --min-api 21 --output "$BuildDir\dex" $classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "=== 5/7: Adding classes.dex to APK ==="
Set-Location "$BuildDir\dex"
& $Jar uf "$BuildDir\unaligned.apk" classes.dex
if ($LASTEXITCODE -ne 0) { throw "jar uf failed" }
Set-Location $ProjectDir

Write-Host "=== 6/7: Zipalign APK ==="
& $Zipalign -v -p 4 "$BuildDir\unaligned.apk" "$BuildDir\aligned.apk" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "=== 7/7: Signing APK ==="
$Keystore = "$BuildDir\debug.keystore"
if (-not (Test-Path $Keystore)) {
    & $Keytool -genkeypair -validity 10000 -dname "CN=GermanTranslator,O=Grammatik,C=DE" -keystore $Keystore -storepass android -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048
}

$FinalApk = "$ProjectDir\GermanTranslator.apk"
if (Test-Path $FinalApk) { Remove-Item $FinalApk -Force }

& $Apksigner sign --ks $Keystore --ks-pass pass:android --key-pass pass:android --out $FinalApk "$BuildDir\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner failed" }

Write-Host "`n=== SUCCESS! Verifying Signed APK ==="
& $Apksigner verify $FinalApk

$apkItem = Get-Item $FinalApk
Write-Host "`nBuild Complete: $($apkItem.FullName) ($([Math]::Round($apkItem.Length / 1KB, 1)) KB)"
