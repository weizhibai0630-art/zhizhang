# Requires a JDK and Android SDK Platform 35 / Build Tools 35.0.0.
[CmdletBinding()]
param(
    [string] $SdkRoot,
    [string] $BuildToolsVersion = '35.0.0',
    [string] $WebRoot,
    [string] $OutputPath,
    [string] $SigningKey,
    [string] $SigningAlias = 'suishou-ledger'
)

$ErrorActionPreference = 'Stop'
$platformVersion = 'android-35'
$localSupport = Join-Path $env:LOCALAPPDATA 'SuishouLedger'
if (!$WebRoot) { $WebRoot = Join-Path $PSScriptRoot '..\web' }
if (!$OutputPath) { $OutputPath = Join-Path $PSScriptRoot '..\dist\SuishouLedger.apk' }

function Invoke-BuildTool([string] $Executable, [string[]] $Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$(Split-Path -Leaf $Executable) exited with code $LASTEXITCODE."
    }
}

if (!$SdkRoot) {
    $SdkRoot = @(
        $env:ANDROID_HOME
        $env:ANDROID_SDK_ROOT
        (Join-Path $env:LOCALAPPDATA 'Android\Sdk')
        (Join-Path $localSupport 'android-sdk')
    ) | Where-Object {
        $_ -and (Test-Path (Join-Path $_ "platforms\$platformVersion\android.jar")) -and
        (Test-Path (Join-Path $_ "build-tools\$BuildToolsVersion\aapt2.exe"))
    } | Select-Object -First 1
}
if (!$SdkRoot) {
    throw "Install Android SDK Platform 35 and Build Tools $BuildToolsVersion, or specify -SdkRoot."
}
$androidJar = (Resolve-Path (Join-Path $SdkRoot "platforms\$platformVersion\android.jar")).ProviderPath
$buildTools = (Resolve-Path (Join-Path $SdkRoot "build-tools\$BuildToolsVersion")).ProviderPath
$aapt = Join-Path $buildTools 'aapt2.exe'
$d8 = Join-Path $buildTools 'd8.bat'
$zipalign = Join-Path $buildTools 'zipalign.exe'
$signer = Join-Path $buildTools 'apksigner.bat'

$jdk = $env:JAVA_HOME
if (!$jdk -or !(Test-Path (Join-Path $jdk 'bin\javac.exe'))) {
    $java = (Get-Command java.exe -ErrorAction Stop).Source
    $homeLine = & {
        $ErrorActionPreference = 'Continue'
        & $java -XshowSettings:properties -version 2>&1 |
            Select-String '^\s*java\.home\s*=\s*(.+)$' | Select-Object -First 1
    }
    if ($homeLine) {
        $jdk = $homeLine.Matches[0].Groups[1].Value.Trim()
    }
}
if (!$jdk -or !(Test-Path (Join-Path $jdk 'bin\javac.exe'))) {
    throw 'Install a JDK (17 recommended) and set JAVA_HOME to its directory.'
}

$webSource = (Resolve-Path $WebRoot).ProviderPath
if (!(Test-Path (Join-Path $webSource 'index.html') -PathType Leaf)) {
    throw 'Web assets must include index.html.'
}
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
$defaultSigning = !$SigningKey
$signingFolder = Join-Path $localSupport 'signing'
$passwordFile = Join-Path $signingFolder 'password.txt'
if ($defaultSigning) {
    $SigningKey = Join-Path $signingFolder 'suishou-ledger.p12'
}
$SigningKey = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($SigningKey)
$originalPassword = $env:SUISHOU_LEDGER_SIGNING_PASSWORD
$originalJavaHome = $env:JAVA_HOME

$tempDirectory = (Resolve-Path ([System.IO.Path]::GetTempPath())).ProviderPath.TrimEnd('\')
$stage = Join-Path $tempDirectory ('suishou-ledger-' + [Guid]::NewGuid().ToString('N'))

try {
    $env:JAVA_HOME = $jdk
    $javac = Join-Path $jdk 'bin\javac.exe'
    $jar = Join-Path $jdk 'bin\jar.exe'
    $keytool = Join-Path $jdk 'bin\keytool.exe'

    if ($defaultSigning -and !$originalPassword -and (Test-Path -LiteralPath $passwordFile)) {
        $env:SUISHOU_LEDGER_SIGNING_PASSWORD = [System.IO.File]::ReadAllText($passwordFile).Trim()
    }
    if ($defaultSigning -and !(Test-Path -LiteralPath $SigningKey)) {
        New-Item -ItemType Directory -Path $signingFolder -Force | Out-Null
        if (!$env:SUISHOU_LEDGER_SIGNING_PASSWORD) {
            $randomBytes = New-Object byte[] 32
            $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
            try { $random.GetBytes($randomBytes) } finally { $random.Dispose() }
            $env:SUISHOU_LEDGER_SIGNING_PASSWORD = [Convert]::ToBase64String($randomBytes)
            [System.IO.File]::WriteAllText($passwordFile, $env:SUISHOU_LEDGER_SIGNING_PASSWORD)
        }
        Invoke-BuildTool $keytool @(
            '-genkeypair', '-noprompt', '-keystore', $SigningKey, '-storetype', 'PKCS12',
            '-storepass:env', 'SUISHOU_LEDGER_SIGNING_PASSWORD', '-alias', $SigningAlias,
            '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000', '-dname', 'CN=Suishou Ledger'
        )
    }
    if (!(Test-Path -LiteralPath $SigningKey -PathType Leaf) -or !$env:SUISHOU_LEDGER_SIGNING_PASSWORD) {
        throw 'Set SUISHOU_LEDGER_SIGNING_PASSWORD and use an accessible signing key.'
    }

    # Some Android command line tools have limited support for non-ASCII project paths.
    $assets = Join-Path $stage 'assets'
    $classes = Join-Path $stage 'classes'
    $generated = Join-Path $stage 'generated'
    $dex = Join-Path $stage 'dex'
    New-Item -ItemType Directory -Path $assets, $classes, $generated, $dex | Out-Null
    Get-ChildItem -LiteralPath $webSource | Copy-Item -Destination $assets -Recurse
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'src') -Destination $stage -Recurse
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'res') -Destination $stage -Recurse
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'AndroidManifest.xml') -Destination $stage

    $resources = Join-Path $stage 'resources.zip'
    $unsignedApk = Join-Path $stage 'unsigned.apk'
    $alignedApk = Join-Path $stage 'aligned.apk'
    $signedApk = Join-Path $stage 'SuishouLedger.apk'
    $classesJar = Join-Path $stage 'classes.jar'
    Invoke-BuildTool $aapt @('compile', '--dir', (Join-Path $stage 'res'), '-o', $resources)
    Invoke-BuildTool $aapt @(
        'link', '-o', $unsignedApk, '-I', $androidJar, '--manifest', (Join-Path $stage 'AndroidManifest.xml'),
        '--java', $generated, $resources
    )
    $javaFiles = @(Get-ChildItem -Path (Join-Path $stage 'src'), $generated -Recurse -Filter '*.java' -File |
        Select-Object -ExpandProperty FullName)
    Invoke-BuildTool $javac (@('--release', '8', '-encoding', 'UTF-8', '-classpath', $androidJar, '-d', $classes) + $javaFiles)
    Invoke-BuildTool $jar @('cf', $classesJar, '-C', $classes, '.')
    Invoke-BuildTool $d8 @('--release', '--min-api', '26', '--lib', $androidJar, '--output', $dex, $classesJar)
    # JAR uses forward slashes for nested assets even when building on Windows.
    Invoke-BuildTool $jar @('uf', $unsignedApk, '-C', $dex, 'classes.dex', '-C', $stage, 'assets')
    Invoke-BuildTool $zipalign @('-f', '-P', '16', '4', $unsignedApk, $alignedApk)
    Invoke-BuildTool $signer @(
        'sign', '--ks', $SigningKey, '--ks-key-alias', $SigningAlias,
        '--ks-pass', 'env:SUISHOU_LEDGER_SIGNING_PASSWORD', '--v1-signing-enabled', 'false',
        '--v2-signing-enabled', 'true', '--v3-signing-enabled', 'true', '--v4-signing-enabled', 'false',
        '--out', $signedApk, $alignedApk
    )
    Invoke-BuildTool $signer @('verify', '--verbose', $signedApk)
    Invoke-BuildTool $zipalign @('-c', '-P', '16', '4', $signedApk)

    New-Item -ItemType Directory -Path (Split-Path -Parent $output) -Force | Out-Null
    Copy-Item -LiteralPath $signedApk -Destination $output -Force
    Get-Item -LiteralPath $output
} finally {
    $env:SUISHOU_LEDGER_SIGNING_PASSWORD = $originalPassword
    $env:JAVA_HOME = $originalJavaHome
    if (Test-Path -LiteralPath $stage) {
        $resolvedStage = (Resolve-Path -LiteralPath $stage).ProviderPath
        $expectedPrefix = $tempDirectory + '\suishou-ledger-'
        if ($resolvedStage.StartsWith($expectedPrefix, [StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $resolvedStage -Recurse -Force
        }
    }
}
