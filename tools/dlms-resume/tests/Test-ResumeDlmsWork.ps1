# Resume-DlmsWork.ps1 자동 시험. 가짜 HWP(OLE 시그니처만 맞춘 바이트)로 zip 처리 동작을 확인한다.
# 실행: pwsh -File tests/Test-ResumeDlmsWork.ps1   (Windows PowerShell 5.1에서도 동작)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
try { [System.Text.Encoding]::RegisterProvider([System.Text.CodePagesEncodingProvider]::Instance) } catch { }

$script = Join-Path (Split-Path -Parent $PSScriptRoot) 'Resume-DlmsWork.ps1'
$root = Join-Path ([System.IO.Path]::GetTempPath()) ('dlms-resume-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$cp949 = [System.Text.Encoding]::GetEncoding(949)
$failures = 0

function Fake-Hwp([string]$tag) {
    $sig = [byte[]](0xD0,0xCF,0x11,0xE0,0xA1,0xB1,0x1A,0xE1)
    return $sig + [System.Text.Encoding]::UTF8.GetBytes($tag)
}
function New-BaseZip([string]$path, $enc, [hashtable]$entries) {
    $fs = [System.IO.File]::Create($path)
    $zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create, $false, $enc)
    foreach ($k in $entries.Keys) {
        $e = $zip.CreateEntry($k)
        $s = $e.Open(); $b = [byte[]]$entries[$k]; $s.Write($b, 0, $b.Length); $s.Dispose()
    }
    $zip.Dispose()
}
function Read-Zip([string]$path, $enc) {
    $map = @{}
    $zip = [System.IO.Compression.ZipFile]::Open($path, 'Read', $enc)
    foreach ($e in $zip.Entries) {
        $ms = New-Object System.IO.MemoryStream
        $s = $e.Open(); $s.CopyTo($ms); $s.Dispose()
        $map[$e.FullName] = $ms.ToArray()
    }
    $zip.Dispose()
    return $map
}
function Has-Utf8Flag([string]$path) {
    $b = [System.IO.File]::ReadAllBytes($path)
    for ($i = 0; $i -le $b.Length - 10; $i++) {
        if ($b[$i] -eq 0x50 -and $b[$i+1] -eq 0x4B -and $b[$i+2] -eq 0x01 -and $b[$i+3] -eq 0x02) {
            if (([BitConverter]::ToUInt16($b, $i + 8) -band 0x0800) -ne 0) { return $true }
        }
    }
    return $false
}
function Check([string]$name, [bool]$ok) {
    if ($ok) { Write-Host "  PASS  $name" } else { Write-Host "  FAIL  $name"; $script:failures++ }
}
function Same([byte[]]$a, [byte[]]$b) {
    if ($a.Length -ne $b.Length) { return $false }
    for ($i = 0; $i -lt $a.Length; $i++) { if ($a[$i] -ne $b[$i]) { return $false } }
    return $true
}
function Run-Script([hashtable]$params) {
    try { & $script @params 6>$null | Out-Null; return $null } catch { return $_.Exception.Message }
}

$P = '기본사업 운영규정(20241202)_'
$baseEntries = @{
    'workspace.xml'    = [System.Text.Encoding]::UTF8.GetBytes('<workspace Version="1.1"><lawname>기본사업 운영규정</lawname></workspace>')
    '현행목차.lmx'     = [System.Text.Encoding]::UTF8.GetBytes('toc-cur')
    '개정목차.lmx'     = [System.Text.Encoding]::UTF8.GetBytes('toc-mod')
    ($P + '규정원본.hwp') = (Fake-Hwp 'base-current')
    ($P + '일부개정.hwp') = (Fake-Hwp 'base-work')
    ($P + '개정이유.hwp') = (Fake-Hwp 'base-reason')
}

# 받은 파일(요청부서가 이름을 바꿔 붙인 형태, 날짜도 다름)
$inbox = Join-Path $root '협조문'
New-Item -ItemType Directory -Path $inbox | Out-Null
[System.IO.File]::WriteAllBytes((Join-Path $inbox '기본사업 운영규정(20241115)_일부개정_기획부.hwp'), (Fake-Hwp 'recv-work'))
[System.IO.File]::WriteAllBytes((Join-Path $inbox '기본사업 운영규정_개정이유.hwp'), (Fake-Hwp 'recv-reason'))
[System.IO.File]::WriteAllBytes((Join-Path $inbox '기본사업 운영규정(일부개정)_신구대비표.hwp'), (Fake-Hwp 'recv-compare'))

Write-Host '[1] CP949 바탕 zip, 폴더 자동 인식(신구대비표 이름에 일부개정 포함), 신구대비표는 새로 추가'
$base1 = Join-Path $root '기본사업 운영규정_xml없음.zip'
New-BaseZip $base1 $cp949 $baseEntries
$err = Run-Script @{ BaseZip = $base1; InputFolder = $inbox }
Check '오류 없이 끝남' ($null -eq $err)
$out1 = Join-Path $root '기본사업 운영규정_xml없음_이어서작업.zip'
Check '결과 zip 생성' (Test-Path -LiteralPath $out1)
if (Test-Path -LiteralPath $out1) {
    $m = Read-Zip $out1 $cp949
    Check '일부개정 교체'   (Same $m[$P + '일부개정.hwp'] (Fake-Hwp 'recv-work'))
    Check '개정이유 교체'   (Same $m[$P + '개정이유.hwp'] (Fake-Hwp 'recv-reason'))
    Check '신구대비표 추가(바탕 이름 규칙)' ($m.ContainsKey($P + '신구대비표.hwp') -and (Same $m[$P + '신구대비표.hwp'] (Fake-Hwp 'recv-compare')))
    Check '규정원본 그대로' (Same $m[$P + '규정원본.hwp'] (Fake-Hwp 'base-current'))
    Check 'workspace.xml 그대로' (Same $m['workspace.xml'] $baseEntries['workspace.xml'])
    Check '목차 그대로' ((Same $m['현행목차.lmx'] $baseEntries['현행목차.lmx']) -and (Same $m['개정목차.lmx'] $baseEntries['개정목차.lmx']))
    Check '항목 수 7' ($m.Count -eq 7)
    Check '이름 인코딩 CP949 유지(UTF-8 플래그 없음)' (-not (Has-Utf8Flag $out1))
}
Check '바탕 zip은 바뀌지 않음' (Same (Read-Zip $base1 $cp949)[$P + '일부개정.hwp'] (Fake-Hwp 'base-work'))

Write-Host '[2] 결과가 이미 있으면 -Force 없이는 거부'
$err = Run-Script @{ BaseZip = $base1; InputFolder = $inbox }
Check '덮어쓰기 거부' ($err -match '이미 있습니다')
$err = Run-Script @{ BaseZip = $base1; InputFolder = $inbox; Force = $true }
Check '-Force면 진행' ($null -eq $err)

Write-Host '[3] UTF-8 바탕 zip은 UTF-8로 유지, 파일 직접 지정'
$base3 = Join-Path $root 'utf8.zip'
New-BaseZip $base3 ([System.Text.Encoding]::UTF8) $baseEntries
$out3 = Join-Path $root 'utf8_out.zip'
$err = Run-Script @{ BaseZip = $base3; Revision = (Join-Path $inbox '기본사업 운영규정(20241115)_일부개정_기획부.hwp'); OutZip = $out3 }
Check '오류 없이 끝남' ($null -eq $err)
if (Test-Path -LiteralPath $out3) {
    $m = Read-Zip $out3 ([System.Text.Encoding]::UTF8)
    Check '일부개정 교체' (Same $m[$P + '일부개정.hwp'] (Fake-Hwp 'recv-work'))
    Check '개정이유는 그대로(지정 안 함)' (Same $m[$P + '개정이유.hwp'] (Fake-Hwp 'base-reason'))
    Check 'UTF-8 플래그 유지' (Has-Utf8Flag $out3)
}

Write-Host '[4] 잘못된 입력 거부'
$hwpx = Join-Path $root 'x_일부개정.hwpx'
[System.IO.File]::WriteAllBytes($hwpx, [byte[]](0x50,0x4B,0x03,0x04,0,0,0,0))
$err = Run-Script @{ BaseZip = $base1; Revision = $hwpx; OutZip = (Join-Path $root 'o4.zip') }
Check 'HWPX 입력은 안내와 함께 거부' ($err -match 'HWPX')
$txt = Join-Path $root 'x_일부개정.hwp'
[System.IO.File]::WriteAllText($txt, 'not a hwp')
$err = Run-Script @{ BaseZip = $base1; Revision = $txt; OutZip = (Join-Path $root 'o5.zip') }
Check 'HWP가 아닌 파일 거부' ($err -match 'HWP\) 문서가 아닙니다')
$base6 = Join-Path $root 'noworkspace.zip'
$e6 = @{}; foreach ($k in $baseEntries.Keys) { if ($k -ne 'workspace.xml') { $e6[$k] = $baseEntries[$k] } }
New-BaseZip $base6 $cp949 $e6
$err = Run-Script @{ BaseZip = $base6; InputFolder = $inbox }
Check 'workspace.xml 없는 zip 거부' ($err -match 'workspace.xml')
Check '실패 시 결과 zip 안 만듦' (-not (Test-Path -LiteralPath (Join-Path $root 'noworkspace_이어서작업.zip')))

Remove-Item -Recurse -Force $root
if ($failures -gt 0) { Write-Host "실패 $failures 건"; exit 1 }
Write-Host '모두 통과'
