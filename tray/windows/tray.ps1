# Jarvis in the Windows notification area (PREVIEW: written, not yet run on a real machine).
#
# Starts `jarvis.exe agent` beside this script and talks to it one JSON line at a time (src/tray-agent.ts). The icon's
# tooltip shows the state (idle, watching, listening, working, waiting for you). Click "Ask Jarvis" and type; push to
# talk is not built on Windows yet. Confirm prompts open in a window of Jarvis's own.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, Microsoft.VisualBasic
$exe = Join-Path $PSScriptRoot 'jarvis.exe'
$psi = New-Object System.Diagnostics.ProcessStartInfo $exe, 'agent'
$psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.CreateNoWindow = $true
$agent = [System.Diagnostics.Process]::Start($psi)
$status = @{ lines = @('Starting'); mode = 'dry'; watching = $false; working = $false }

function Send($o) { $agent.StandardInput.WriteLine(($o | ConvertTo-Json -Compress)); $agent.StandardInput.Flush() }

# The Jarvis viewfinder on the 14 grid, drawn at 16 px: idle is the corners only, dimmed; watching adds the center square
# outlined; listening fills it; working steps the corners in; waiting fills the center and drops the top-right corner.
function Draw-Icon($state) {
  $bmp = New-Object System.Drawing.Bitmap 16, 16
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::Transparent)
  $alpha = $(if ($state -eq 'idle') { 140 } else { 255 })
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb($alpha, 17, 17, 17)), 1.8
  $pen.LineJoin = 'Miter'
  $k = 16 / 14; $d = $(if ($state -eq 'working') { 1.2 } else { 0 })
  function P($x, $y) { New-Object System.Drawing.PointF ([float]($x * $k)), ([float]($y * $k)) }
  $corners = @(@(@(2, 5), @(2, 2), @(5, 2), 1, 1), @(@(9, 2), @(12, 2), @(12, 5), -1, 1), @(@(12, 9), @(12, 12), @(9, 12), -1, -1), @(@(5, 12), @(2, 12), @(2, 9), 1, -1))
  for ($i = 0; $i -lt 4; $i++) {
    if ($state -eq 'waiting' -and $i -eq 1) { continue }
    $c = $corners[$i]; $sx = $c[3] * $d; $sy = $c[4] * $d
    $g.DrawLines($pen, [System.Drawing.PointF[]]@((P ($c[0][0] + $sx) ($c[0][1] + $sy)), (P ($c[1][0] + $sx) ($c[1][1] + $sy)), (P ($c[2][0] + $sx) ($c[2][1] + $sy))))
  }
  if ($state -eq 'listening' -or $state -eq 'waiting') { $g.FillRectangle((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(17, 17, 17))), [float](4.8 * $k), [float](4.8 * $k), [float](4.4 * $k), [float](4.4 * $k)) }
  elseif ($state -ne 'idle') { $g.DrawRectangle($pen, [float](5.6 * $k), [float](5.6 * $k), [float](2.8 * $k), [float](2.8 * $k)) }
  [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}

$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = Draw-Icon 'idle'; $icon.Text = 'Jarvis'; $icon.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$icon.ContextMenuStrip = $menu

function Build-Menu {
  $menu.Items.Clear()
  foreach ($l in $status.lines) { $i = $menu.Items.Add($l); $i.Enabled = $false }
  [void]$menu.Items.Add('-')
  $menu.Items.Add('Ask Jarvis...').add_Click({
    $t = [Microsoft.VisualBasic.Interaction]::InputBox('What should Jarvis do?', 'Ask Jarvis', '')
    if ($t) { Send @{ c = 'ask'; text = $t } }
  }) | Out-Null
  foreach ($m in @(@('dry', 'Dry run: plan, act on nothing'), @('drive', 'Drive: act, asking before anything consequential'), @('guide', 'Guide: point and explain, never act'))) {
    $id = $m[0]; $item = $menu.Items.Add($m[1]); $item.Checked = ($status.mode -eq $id)
    $item.add_Click({ Send @{ c = 'mode'; mode = $id } }.GetNewClosure())
  }
  $w = $menu.Items.Add('Watch my activity'); $w.Checked = [bool]$status.watching; $w.add_Click({ Send @{ c = 'watch'; on = -not [bool]$status.watching } })
  $s = $menu.Items.Add('Stop'); $s.Enabled = [bool]$status.working; $s.add_Click({ Send @{ c = 'stop' } })
  $menu.Items.Add('Open dashboard').add_Click({ Send @{ c = 'dashboard' } }) | Out-Null
  $menu.Items.Add('Settings...').add_Click({ Send @{ c = 'setup' } }) | Out-Null
  [void]$menu.Items.Add('-')
  $menu.Items.Add('Bring Jarvis to your business').add_Click({ Start-Process 'https://ferratalabs.ai/contact/?utm_source=jarvis&utm_medium=product&utm_campaign=parallax' }) | Out-Null
  [void]$menu.Items.Add('-')
  $menu.Items.Add('Quit Jarvis').add_Click({ Send @{ c = 'quit' } }) | Out-Null
}

function Handle($m) {
  switch ($m.t) {
    'status' { $script:status = $m; $icon.Icon = Draw-Icon $m.state; $icon.Text = ('Jarvis: ' + $m.lines[0]).Substring(0, [Math]::Min(63, ('Jarvis: ' + $m.lines[0]).Length)); Build-Menu }
    'confirm' {
      $r = [System.Windows.Forms.MessageBox]::Show("$($m.title)`n`nJarvis wants to do this for you. Allow once?", 'Jarvis is waiting for you', 'YesNo', 'Question', 'Button2')
      Send @{ c = 'confirm'; id = $m.id; ok = ($r -eq 'Yes') }
    }
    'question' { $t = [Microsoft.VisualBasic.Interaction]::InputBox($m.text, 'Jarvis asks', ''); Send @{ c = 'answer'; id = $m.id; text = $(if ($t) { $t } else { $null }) } }
    'open' { Start-Process $m.url }
    'say' { $icon.ShowBalloonTip(4000, 'Jarvis', $m.text, 'None') }
    'bye' { $icon.Visible = $false; [System.Windows.Forms.Application]::Exit() }
  }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$pending = $agent.StandardOutput.ReadLineAsync()
$timer.add_Tick({
  while ($pending.IsCompleted) {
    $line = $pending.Result
    if ($null -eq $line) { $icon.Visible = $false; [System.Windows.Forms.Application]::Exit(); return }
    try { Handle ($line | ConvertFrom-Json) } catch { }
    $script:pending = $agent.StandardOutput.ReadLineAsync()
  }
})
$timer.Start()
Build-Menu
Send @{ c = 'hello' }
[System.Windows.Forms.Application]::Run()
