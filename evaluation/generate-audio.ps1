param([string]$VoiceName)

$root = Split-Path -Parent $PSScriptRoot
$audioDir = Join-Path $root '.evaluation/audio'
New-Item -ItemType Directory -Path $audioDir -Force | Out-Null
Add-Type -AssemblyName System.Speech
$fixture = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'scenarios.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
    16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
    if ($VoiceName) { $synth.SelectVoice($VoiceName) }
    foreach ($item in $fixture.audio) {
        $synth.SetOutputToWaveFile((Join-Path $audioDir $item.audio), $format)
        $synth.Speak($item.text)
        $synth.SetOutputToNull()
    }
    @{
        engine = 'Windows System.Speech / SAPI'
        source = 'Locally synthesized from the frozen fictional utterances'
        voice = $synth.Voice.Name
        rate = $synth.Rate
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $audioDir 'manifest.json') -Encoding UTF8
} finally {
    $synth.Dispose()
}
Write-Output $audioDir
