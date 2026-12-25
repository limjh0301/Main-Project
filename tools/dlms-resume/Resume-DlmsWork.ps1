<#
.SYNOPSIS
  협조문으로 받은 HWP 파일(일부개정·개정이유·신구대비표)로 DLMS 편집기 작업파일(zip)을 다시 만든다.

.DESCRIPTION
  DLMS 편집기의 "불러오기"는 "임시저장" zip(workspace.xml, 목차 .lmx, HWP 4종)만 읽는다.
  요청부서는 HWP 3종만 보내므로 담당자는 이어서 편집할 수 없다.

  이 스크립트는 편집기를 고치지 않고 이 빈틈을 메운다.
    1) 담당자가 편집기에서 같은 현행 규정으로 [작업시작] -> 바로 [임시저장] 해서 "바탕 zip"을 만든다.
    2) 스크립트가 바탕 zip의 일부개정/개정이유/신구대비표 HWP를 받은 파일로 바꿔 넣는다.
       파일 이름은 바탕 zip 이름 규칙(규정명(날짜)_종류.hwp)을 그대로 따른다.
    3) 편집기에서 [불러오기]로 새 zip을 열어 이어서 작업한다.

  원본(바탕 zip)은 바꾸지 않는다. 결과는 같은 폴더에 "<바탕이름>_이어서작업.zip"으로 만든다.

.PARAMETER BaseZip
  편집기에서 [임시저장]으로 만든 바탕 zip 경로.
.PARAMETER Revision
  받은 일부개정(작업규정) 파일. .hwp 또는 .hwpx
.PARAMETER Reason
  받은 개정이유 파일(선택). .hwp 또는 .hwpx
.PARAMETER Compare
  받은 신구대비표 파일(선택). .hwp 또는 .hwpx
.PARAMETER InputFolder
  받은 파일들이 들어 있는 폴더. 파일 이름에 "일부개정|작업규정", "개정이유", "신구대비표"가 들어 있으면 자동으로 찾는다.
.PARAMETER OutZip
  결과 zip 경로(선택). 기본은 바탕 zip 옆 "<이름>_이어서작업.zip".
.PARAMETER Force
  결과 zip이 이미 있으면 덮어쓴다.

.EXAMPLE
  .\Resume-DlmsWork.ps1 -BaseZip "C:\LMXAppData\comp\기본사업 운영규정_xml없음.zip" -InputFolder "D:\협조문\기본사업"
#>
[CmdletBinding()]
param(
    [string]$BaseZip,
    [string]$Revision,
    [string]$Reason,
    [string]$Compare,
    [string]$InputFolder,
    [string]$OutZip,
    [switch]$Force
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

# .NET Core(PowerShell 7)에서는 CP949를 쓰려면 등록이 필요하다. Windows PowerShell 5.1은 필요 없다.
try {
    $provider = [System.Text.CodePagesEncodingProvider]::Instance
    [System.Text.Encoding]::RegisterProvider($provider)
} catch { }

# 바탕 zip 안의 HWP 종류(파일 이름 끝)
$SLOT_WORK    = @('일부개정', '전부개정', '작업규정')
$SLOT_REASON  = @('개정이유')
$SLOT_COMPARE = @('신구대비표')

function Write-Step([string]$msg) { Write-Host "[이어서작업] $msg" }

function Select-FileDialog([string]$title, [string]$filter) {
    try { Add-Type -AssemblyName System.Windows.Forms } catch { return $null }
    $dlg = New-Object System.Windows.Forms.OpenFileDialog
    $dlg.Title = $title
    $dlg.Filter = $filter
    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { return $dlg.FileName }
    return $null
}

function Get-FileKind([string]$path) {
    # 'hwp'(OLE 복합문서), 'hwpx'(zip), 'unknown'
    $fs = [System.IO.File]::OpenRead($path)
    try {
        $buf = New-Object byte[] 8
        $n = $fs.Read($buf, 0, 8)
    } finally { $fs.Dispose() }
    if ($n -ge 8 -and $buf[0] -eq 0xD0 -and $buf[1] -eq 0xCF -and $buf[2] -eq 0x11 -and $buf[3] -eq 0xE0) { return 'hwp' }
    if ($n -ge 4 -and $buf[0] -eq 0x50 -and $buf[1] -eq 0x4B -and $buf[2] -eq 0x03 -and $buf[3] -eq 0x04) { return 'hwpx' }
    return 'unknown'
}

function Get-ZipNameEncoding([string]$zipPath) {
    # 중앙 디렉터리를 직접 읽어 파일 이름 인코딩을 판단한다.
    #  - 범용 플래그 bit 11이 켜진 항목이 있으면 UTF-8
    #  - 아니면 CP949(한국어 Windows 기본). 편집기가 만든 zip과 같은 방식으로 다시 쓰기 위해서다.
    $bytes = [System.IO.File]::ReadAllBytes($zipPath)
    # 파일 끝에서 EOCD(PK\x05\x06)를 찾는다(뒤쪽 주석 최대 64KB).
    $eocd = -1
    $stop = [Math]::Max(0, $bytes.Length - 65557)
    for ($i = $bytes.Length - 22; $i -ge $stop; $i--) {
        if ($bytes[$i] -eq 0x50 -and $bytes[$i+1] -eq 0x4B -and $bytes[$i+2] -eq 0x05 -and $bytes[$i+3] -eq 0x06) { $eocd = $i; break }
    }
    if ($eocd -lt 0) { throw "zip 형식이 아닙니다: $zipPath" }
    $count = [BitConverter]::ToUInt16($bytes, $eocd + 10)
    $pos   = [int][BitConverter]::ToUInt32($bytes, $eocd + 16)
    $utf8 = $false
    for ($k = 0; $k -lt $count; $k++) {
        if ($bytes[$pos] -ne 0x50 -or $bytes[$pos+1] -ne 0x4B -or $bytes[$pos+2] -ne 0x01 -or $bytes[$pos+3] -ne 0x02) { break }
        $flags = [BitConverter]::ToUInt16($bytes, $pos + 8)
        if (($flags -band 0x0800) -ne 0) { $utf8 = $true; break }
        $pos += 46 + [BitConverter]::ToUInt16($bytes, $pos + 28) + [BitConverter]::ToUInt16($bytes, $pos + 30) + [BitConverter]::ToUInt16($bytes, $pos + 32)
    }
    if ($utf8) { return [System.Text.Encoding]::UTF8 }
    return [System.Text.Encoding]::GetEncoding(949)
}

function Find-Slot($entries, [string[]]$suffixes) {
    foreach ($e in $entries) {
        foreach ($s in $suffixes) {
            if ($e.FullName -match ('_' + [regex]::Escape($s) + '\.hwp$')) { return $e }
        }
    }
    return $null
}

function Find-InputFile([string]$folder, [string[]]$keywords, [string[]]$exclude) {
    $files = Get-ChildItem -LiteralPath $folder -File | Where-Object { $_.Extension -match '^\.(hwp|hwpx)$' }
    foreach ($x in $exclude) { $files = @($files | Where-Object { $_.BaseName -notlike "*$x*" }) }
    foreach ($k in $keywords) {
        $hit = @($files | Where-Object { $_.BaseName -like "*$k*" })
        if ($hit.Count -gt 1) { throw "'$folder' 안에 '$k'가 들어간 파일이 여러 개입니다: $($hit.Name -join ', '). 파일을 직접 지정하세요." }
        if ($hit.Count -eq 1) { return $hit[0].FullName }
    }
    return $null
}

function Assert-HwpInput([string]$label, [string]$path) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "$label 파일이 없습니다: $path" }
    $kind = Get-FileKind $path
    if ($kind -eq 'hwpx') {
        throw "$label 파일이 HWPX 형식입니다: $path`n  현재 단계는 HWP(.hwp)만 지원합니다. 한글에서 [다른 이름으로 저장] -> 'HWP 문서'로 저장한 뒤 다시 실행하세요."
    }
    if ($kind -ne 'hwp') { throw "$label 파일이 한글(HWP) 문서가 아닙니다: $path" }
}

# ---------------------------------------------------------------- 입력 정리
if (-not $BaseZip) {
    $BaseZip = Select-FileDialog '편집기에서 [임시저장]한 바탕 zip을 고르세요 (C:\LMXAppData\comp)' 'ZIP (*.zip)|*.zip'
}
if (-not $BaseZip) { throw '바탕 zip(-BaseZip)이 필요합니다.' }
$BaseZip = (Resolve-Path -LiteralPath $BaseZip).Path

if ($InputFolder) {
    $InputFolder = (Resolve-Path -LiteralPath $InputFolder).Path
    # 일부개정 파일을 찾을 때는 이름에 개정이유·신구대비표가 들어간 파일을 뺀다(예: "OO규정(일부개정)_신구대비표.hwp")
    if (-not $Revision) { $Revision = Find-InputFile $InputFolder $SLOT_WORK ($SLOT_REASON + $SLOT_COMPARE) }
    if (-not $Reason)   { $Reason   = Find-InputFile $InputFolder $SLOT_REASON @() }
    if (-not $Compare)  { $Compare  = Find-InputFile $InputFolder $SLOT_COMPARE @() }
}
if (-not $Revision) {
    $Revision = Select-FileDialog '받은 [일부개정] 파일을 고르세요' 'HWP (*.hwp;*.hwpx)|*.hwp;*.hwpx'
}
if (-not $Revision) { throw '일부개정 파일(-Revision)이 필요합니다.' }

$inputs = @(
    @{ Label = '일부개정';   Path = $Revision; Slots = $SLOT_WORK;    Required = $true  },
    @{ Label = '개정이유';   Path = $Reason;   Slots = $SLOT_REASON;  Required = $false },
    @{ Label = '신구대비표'; Path = $Compare;  Slots = $SLOT_COMPARE; Required = $false }
)
foreach ($in in $inputs) {
    if ($in.Path) {
        $in.Path = (Resolve-Path -LiteralPath $in.Path).Path
        Assert-HwpInput $in.Label $in.Path
    }
}

if (-not $OutZip) {
    $dir  = [System.IO.Path]::GetDirectoryName($BaseZip)
    $name = [System.IO.Path]::GetFileNameWithoutExtension($BaseZip)
    $OutZip = Join-Path $dir ($name + '_이어서작업.zip')
}
if ((Test-Path -LiteralPath $OutZip) -and -not $Force) {
    throw "결과 파일이 이미 있습니다: $OutZip (덮어쓰려면 -Force)"
}
if ([System.IO.Path]::GetFullPath($OutZip) -eq $BaseZip) { throw '결과 zip은 바탕 zip과 다른 경로여야 합니다.' }

# ---------------------------------------------------------------- 바탕 zip 점검
$enc = Get-ZipNameEncoding $BaseZip
Write-Step "바탕 zip: $BaseZip (파일 이름 인코딩: $($enc.WebName))"

$probe = [System.IO.Compression.ZipFile]::Open($BaseZip, 'Read', $enc)
try {
    $names = @($probe.Entries | ForEach-Object { $_.FullName })
    if (-not ($names -contains 'workspace.xml')) {
        throw "바탕 zip에 workspace.xml이 없습니다. 편집기 [임시저장]으로 만든 zip인지 확인하세요."
    }
    $workEntry = Find-Slot $probe.Entries $SLOT_WORK
    if (-not $workEntry) {
        throw "바탕 zip에 '..._일부개정.hwp'(작업규정)가 없습니다. 들어 있는 파일: $($names -join ', ')"
    }
    # 규정명(날짜)_ 앞부분: 개정이유·신구대비표가 바탕 zip에 아직 없을 때 같은 이름 규칙으로 새로 넣기 위함
    $prefix = $workEntry.FullName.Substring(0, $workEntry.FullName.LastIndexOf('_') + 1)
    $plan = @()
    foreach ($in in $inputs) {
        if (-not $in.Path) { continue }
        $slot = Find-Slot $probe.Entries $in.Slots
        if ($slot) { $target = $slot.FullName } else { $target = $prefix + $in.Slots[0] + '.hwp' }
        $plan += @{ Label = $in.Label; Source = $in.Path; Target = $target; Existed = [bool]$slot }
    }
} finally { $probe.Dispose() }

# ---------------------------------------------------------------- 새 zip 만들기
Copy-Item -LiteralPath $BaseZip -Destination $OutZip -Force
$fs = [System.IO.File]::Open($OutZip, 'Open', 'ReadWrite')
try {
    $zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Update, $true, $enc)
    try {
        foreach ($p in $plan) {
            $old = $zip.GetEntry($p.Target)
            if ($old) { $old.Delete() }
            $entry = $zip.CreateEntry($p.Target, [System.IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = [DateTimeOffset]::Now
            $dst = $entry.Open()
            try {
                $src = [System.IO.File]::OpenRead($p.Source)
                try { $src.CopyTo($dst) } finally { $src.Dispose() }
            } finally { $dst.Dispose() }
            if ($p.Existed) { $how = '교체' } else { $how = '추가' }
            Write-Step ("{0,-6} {1} <- {2}" -f $how, $p.Target, [System.IO.Path]::GetFileName($p.Source))
        }
    } finally { $zip.Dispose() }
} finally { $fs.Dispose() }

Write-Step "완료: $OutZip"
Write-Step '다음 단계: 편집기 [불러오기] -> 이 zip 선택 -> [목차갱신] -> 일부개정 내용 확인 -> [개정태그 생성]부터 이어서 작업'
