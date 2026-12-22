# jarvis-helper for Windows (PREVIEW: written against the same interface as macOS, not yet run on a real machine).
#
# One command per call, JSON out, the same commands as the macOS helper:
#   front | screen | idle | capture -Out F -MaxWidth N -Hide a,b | elements -Max N | element-at X Y | focused
#   click X Y [-Button right] [-Count 2] | type (text on standard input) | key COMBO | scroll DX DY
#   target -App NAME | window-capture -ProcessId N -Out F -MaxWidth N | window-elements -ProcessId N -Max N
#   ax-press | ax-set (JSON on standard input) | raise -ProcessId N       working in a window that is not in front
#   point X Y TEXT | watch | confirm (JSON on standard input) | running
#
# Input goes through SendInput, every event marked with Jarvis's marker in dwExtraInfo, so the watcher (a low-level
# keyboard and mouse hook) never mistakes Jarvis for the person. Accessibility is UI Automation. Window titles are
# never read; a password field (IsPassword) is never read.
param([Parameter(Position = 0)][string]$Command, [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class J {
  public const uint MARKER = 0x4A415256;
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize, dwTime; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO i);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; i.u.ki.dwExtraInfo = (IntPtr)MARKER; return i; }
  static INPUT Mouse(uint flags, uint data) { var i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; i.u.mi.dwExtraInfo = (IntPtr)MARKER; return i; }
  public static void Send(params INPUT[] xs) { SendInput((uint)xs.Length, xs, Marshal.SizeOf(typeof(INPUT))); }
  public static void Click(int x, int y, bool right, int count) {
    SetCursorPos(x, y);
    for (int c = 0; c < count; c++) Send(Mouse(right ? 0x0008u : 0x0002u, 0), Mouse(right ? 0x0010u : 0x0004u, 0));
  }
  public static void Scroll(int dx, int dy) { if (dy != 0) Send(Mouse(0x0800, unchecked((uint)(-dy * 120)))); if (dx != 0) Send(Mouse(0x1000, unchecked((uint)(dx * 120)))); }
  public static void Unicode(string s) { foreach (char ch in s) { Send(Key(0, ch, 0x0004), Key(0, ch, 0x0004 | 0x0002)); } }
  public static void Combo(ushort[] mods, ushort vk) {
    // Down and up in one call; the modifiers are let go even if sending the key fails.
    try {
      foreach (var m in mods) Send(Key(m, 0, 0));
      Send(Key(vk, 0, 0), Key(vk, 0, 0x0002));
    } finally {
      for (int i = mods.Length - 1; i >= 0; i--) Send(Key(mods[i], 0, 0x0002));
    }
  }
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  /// Key-ups for every modifier and button-ups for any mouse button down. Presses nothing.
  public static void ReleaseAll() {
    foreach (ushort m in new ushort[] { 0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5 }) Send(Key(m, 0, 0x0002));
    if ((GetAsyncKeyState(0x01) & 0x8000) != 0) Send(Mouse(0x0004, 0));
    if ((GetAsyncKeyState(0x02) & 0x8000) != 0) Send(Mouse(0x0010, 0));
  }
  public static uint IdleMs() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); GetLastInputInfo(ref i); return (uint)Environment.TickCount - i.dwTime; }
}
"@

function Out-Json($o) { $o | ConvertTo-Json -Compress -Depth 6 }
function Fail($m) { Out-Json @{ error = $m }; exit 1 }
function Front-Process { $p = 0; [void][J]::GetWindowThreadProcessId([J]::GetForegroundWindow(), [ref]$p); Get-Process -Id $p -ErrorAction SilentlyContinue }
function Describe($el) {
  try {
    $c = $el.Current
    $r = $c.BoundingRectangle
    if ($r.IsEmpty -or $r.Width -lt 2) { return $null }
    $role = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    if ($role -eq 'Window') { return $null }
    $d = [ordered]@{ role = $role; label = [string]$c.Name; x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }
    if ($c.IsPassword) { $d.secure = $true }
    elseif ($role -eq 'Edit') {
      $vp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $d.value = [string]$vp.Current.Value }
    }
    if (-not $c.IsEnabled) { $d.enabled = $false }
    if ($c.HasKeyboardFocus) { $d.focused = $true }
    return $d
  } catch { return $null }
}

function Arg($name, $default) { $i = [array]::IndexOf($Rest, $name); if ($i -ge 0) { $Rest[$i + 1] } else { $default } }
function Same-Element($q) {
  # The element at a path, only when it is still the one that was judged: the same role and name.
  $p = Get-Process -Id ([int]$q.pid) -ErrorAction SilentlyContinue
  if (-not $p -or $p.MainWindowHandle -eq 0) { Fail 'That window is not open any more.' }
  $w = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $el = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
  foreach ($part in ([string]$q.path).Split('.')) {
    $el = $w.GetFirstChild($el); for ($n = 0; $n -lt [int]$part -and $el; $n++) { $el = $w.GetNextSibling($el) }
    if (-not $el) { Fail 'The window changed since Jarvis looked, so nothing was done.' }
  }
  $d = Describe $el
  if (-not $d -or $d.role -ne $q.role -or $d.label -ne $q.label) { Fail 'The window changed since Jarvis looked, so nothing was done.' }
  return $el
}

$vk = @{ enter = 0x0D; tab = 0x09; space = 0x20; backspace = 0x08; delete = 0x2E; forwarddelete = 0x2E; esc = 0x1B; left = 0x25; up = 0x26; right = 0x27; down = 0x28; home = 0x24; end = 0x23; pageup = 0x21; pagedown = 0x22 }
$mods = @{ ctrl = 0x11; cmd = 0x11; alt = 0x12; shift = 0x10 }  # cmd means ctrl on Windows

switch ($Command) {
  'front' { $p = Front-Process; Out-Json @{ app = $(if ($p) { if ($p.Description) { $p.Description } else { $p.ProcessName } } else { $null }); pid = $(if ($p) { $p.Id } else { $null }) } }
  'running' { Out-Json @{ apps = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.ProcessName }) } }
  'screen' { $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; Out-Json @{ w = $b.Width; h = $b.Height } }
  'idle' { Out-Json @{ seconds = [math]::Floor([J]::IdleMs() / 1000) } }
  'capture' {
    $out = $Rest[[array]::IndexOf($Rest, '-Out') + 1]
    $maxW = [int]$Rest[[array]::IndexOf($Rest, '-MaxWidth') + 1]
    $hide = @(); $hi = [array]::IndexOf($Rest, '-Hide'); if ($hi -ge 0) { $hide = $Rest[$hi + 1].Split(',') | Where-Object { $_ } }
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    # Hidden applications' windows are painted over before the picture goes anywhere.
    $hiddenIds = @(Get-Process | Where-Object { $hide -contains $_.ProcessName -or ($_.Description -and $hide -contains $_.Description) } | ForEach-Object { $_.Id })
    $rects = New-Object System.Collections.ArrayList
    [J]::EnumWindows({ param($h, $l) if ([J]::IsWindowVisible($h)) { $p = 0; [void][J]::GetWindowThreadProcessId($h, [ref]$p); if ($hiddenIds -contains $p) { $r = New-Object J+RECT; [void][J]::GetWindowRect($h, [ref]$r); [void]$rects.Add($r) } }; return $true }, [IntPtr]::Zero) | Out-Null
    foreach ($r in $rects) { $g.FillRectangle([System.Drawing.Brushes]::Black, $r.Left - $b.X, $r.Top - $b.Y, $r.Right - $r.Left, $r.Bottom - $r.Top) }
    $scale = [math]::Min(1.0, $maxW / $b.Width)
    $w = [int]($b.Width * $scale); $h = [int]($b.Height * $scale)
    $small = New-Object System.Drawing.Bitmap $bmp, $w, $h
    $small.Save($out, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    Out-Json @{ width = $w; height = $h; screen = @{ w = $b.Width; h = $b.Height } }
  }
  'elements' {
    $max = 150; $mi = [array]::IndexOf($Rest, '-Max'); if ($mi -ge 0) { $max = [int]$Rest[$mi + 1] }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([J]::GetForegroundWindow())
    $list = New-Object System.Collections.ArrayList
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $queue = New-Object System.Collections.Queue; $queue.Enqueue($root)
    $deadline = (Get-Date).AddSeconds(2)
    while ($queue.Count -gt 0 -and $list.Count -lt $max -and (Get-Date) -lt $deadline) {
      $el = $queue.Dequeue()
      $d = Describe $el; if ($d -and ($d.label -or $d.role -eq 'Edit')) { [void]$list.Add($d) }
      $c = $walker.GetFirstChild($el); while ($c) { $queue.Enqueue($c); $c = $walker.GetNextSibling($c) }
    }
    Out-Json @{ elements = @($list) }
  }
  'element-at' { $el = [System.Windows.Automation.AutomationElement]::FromPoint((New-Object System.Windows.Point ([double]$Rest[0]), ([double]$Rest[1]))); Out-Json @{ element = (Describe $el) } }
  'focused' {
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    $p = Front-Process
    if (-not $el) { Out-Json @{ role = ''; label = ''; secure = $false; app = $p.ProcessName } }
    else { Out-Json @{ role = ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''); label = [string]$el.Current.Name; secure = [bool]$el.Current.IsPassword; app = $p.ProcessName } }
  }
  'click' { $right = $Rest -contains 'right'; $count = 1; $ci = [array]::IndexOf($Rest, '-Count'); if ($ci -ge 0) { $count = [int]$Rest[$ci + 1] }; [J]::Click([int]$Rest[0], [int]$Rest[1], $right, $count); Out-Json @{ ok = $true } }
  'type' { $text = [Console]::In.ReadToEnd(); foreach ($line in ($text -split "`n")) { [J]::Unicode($line.TrimEnd("`r")) }; Out-Json @{ ok = $true } }
  'key' {
    $parts = $Rest[0].ToLower().Split('+'); $m = @(); $k = $null
    foreach ($p in $parts) { if ($mods.ContainsKey($p)) { $m += [uint16]$mods[$p] } elseif ($vk.ContainsKey($p)) { $k = [uint16]$vk[$p] } elseif ($p.Length -eq 1) { $k = [uint16][char]$p.ToUpper() } }
    if ($null -eq $k) { Fail "Unknown key in $($Rest[0])." }
    [J]::Combo([uint16[]]$m, $k); Out-Json @{ ok = $true }
  }
  'scroll' { [J]::Scroll([int]$Rest[0], [int]$Rest[1]); Out-Json @{ ok = $true } }
  'release-all' { [J]::ReleaseAll(); Out-Json @{ ok = $true } }
  'target' {
    $name = Arg '-App' ''
    $all = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 })
    $p = $all | Where-Object { $_.Description -eq $name -or $_.ProcessName -eq $name } | Select-Object -First 1
    if (-not $p) { $p = $all | Where-Object { $_.Description -like "* $name" } | Select-Object -First 1 }
    # Jarvis's own windows (this helper draws the confirm window) are never worked in.
    if (-not $p -or $p.ProcessName -match '^(powershell|pwsh|jarvis.*)$') { Out-Json @{ app = $null } }
    else {
      $r = New-Object J+RECT; [void][J]::GetWindowRect($p.MainWindowHandle, [ref]$r)
      $f = Front-Process
      Out-Json @{ app = $(if ($p.Description) { $p.Description } else { $p.ProcessName }); pid = $p.Id; window = 1; inFront = ($f -and $f.Id -eq $p.Id); frame = @{ x = $r.Left; y = $r.Top; w = $r.Right - $r.Left; h = $r.Bottom - $r.Top } }
    }
  }
  'window-capture' {
    $p = Get-Process -Id ([int](Arg '-ProcessId' 0)); $out = Arg '-Out' ''; $maxW = [int](Arg '-MaxWidth' 1280)
    if ([J]::IsIconic($p.MainWindowHandle)) { Fail 'That window is minimized, so it has no picture.' }
    $r = New-Object J+RECT; [void][J]::GetWindowRect($p.MainWindowHandle, [ref]$r)
    $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
    # The window draws itself (PW_RENDERFULLCONTENT), so nothing over it is in the picture.
    $bmp = New-Object System.Drawing.Bitmap $w, $h; $g = [System.Drawing.Graphics]::FromImage($bmp); $dc = $g.GetHdc()
    $ok = [J]::PrintWindow($p.MainWindowHandle, $dc, 2); $g.ReleaseHdc($dc)
    if (-not $ok) { Fail 'That window could not be pictured.' }
    $scale = [math]::Min(1.0, $maxW / $w); $sw = [int]($w * $scale); $sh = [int]($h * $scale)
    (New-Object System.Drawing.Bitmap $bmp, $sw, $sh).Save($out, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    Out-Json @{ width = $sw; height = $sh; screen = @{ w = $w; h = $h } }
  }
  'window-elements' {
    $p = Get-Process -Id ([int](Arg '-ProcessId' 0)); $max = [int](Arg '-Max' 200)
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $list = New-Object System.Collections.ArrayList; $queue = New-Object System.Collections.Queue
    $queue.Enqueue(@([System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle), ''))
    $deadline = (Get-Date).AddSeconds(3)
    while ($queue.Count -gt 0 -and $list.Count -lt $max -and (Get-Date) -lt $deadline) {
      $el, $path = $queue.Dequeue()
      $d = Describe $el; if ($path -and $d -and ($d.label -or $d.role -eq 'Edit')) { $d.path = $path; [void]$list.Add($d) }
      $n = 0; $c = $walker.GetFirstChild($el)
      while ($c -and $n -lt 400) { $queue.Enqueue(@($c, $(if ($path) { "$path.$n" } else { "$n" }))); $n++; $c = $walker.GetNextSibling($c) }
    }
    Out-Json @{ elements = @($list) }
  }
  'ax-press' {
    $el = Same-Element ([Console]::In.ReadToEnd() | ConvertFrom-Json); $x = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$x)) { $x.Invoke() }
    elseif ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$x)) { $x.Toggle() }
    elseif ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$x)) { $x.Select() }
    elseif ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$x)) { $x.Expand() }
    else { Fail 'That control does not take a press in the background.' }
    Out-Json @{ ok = $true }
  }
  'ax-set' {
    $q = [Console]::In.ReadToEnd() | ConvertFrom-Json; $el = Same-Element $q; $x = $null
    if ($el.Current.IsPassword -and -not $q.secure) { Fail 'That is a password field.' }
    if (-not $el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$x) -or $x.Current.IsReadOnly) { Fail 'That field does not take text in the background.' }
    $before = [string]$x.Current.Value
    if ($q.how -eq 'insert' -and $before) { Fail 'That field does not take text at its cursor in the background.' }
    $x.SetValue($(if ($q.how -eq 'replace') { [string]$q.text } else { $before + [string]$q.text })); Out-Json @{ ok = $true }
  }
  'raise' { $p = Get-Process -Id ([int](Arg '-ProcessId' 0)); Out-Json @{ ok = [J]::SetForegroundWindow($p.MainWindowHandle) } }
  'point' {
    $f = New-Object System.Windows.Forms.Form
    $f.FormBorderStyle = 'None'; $f.TopMost = $true; $f.ShowInTaskbar = $false; $f.BackColor = [System.Drawing.Color]::FromArgb(17, 17, 17); $f.ForeColor = [System.Drawing.Color]::White
    $f.StartPosition = 'Manual'; $f.Location = New-Object System.Drawing.Point ([int]$Rest[0] - 10), ([int]$Rest[1] + 24); $f.AutoSize = $true
    $l = New-Object System.Windows.Forms.Label; $l.Text = $Rest[2]; $l.AutoSize = $true; $l.Padding = '8,6,8,6'; $f.Controls.Add($l)
    $t = New-Object System.Windows.Forms.Timer; $t.Interval = 3500; $t.Add_Tick({ $f.Close() }); $t.Start()
    [void]$f.ShowDialog()
  }
  'confirm' {
    $req = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $f = New-Object System.Windows.Forms.Form
    $f.Text = 'Jarvis is waiting for you'; $f.Width = 480; $f.Height = 300; $f.TopMost = $true; $f.StartPosition = 'CenterScreen'
    $f.BackColor = [System.Drawing.Color]::White; $f.Font = New-Object System.Drawing.Font 'Segoe UI', 10
    $l = New-Object System.Windows.Forms.Label; $l.Text = "$($req.title)`n`n$($req.action)`n`n$(if ($req.details) { "$($req.details)`n`n" })$($req.reason)"; $l.AutoEllipsis = $true; $l.Dock = 'Top'; $l.Height = 180; $l.Padding = '16,16,16,0'
    $no = New-Object System.Windows.Forms.Button; $no.Text = 'Not now'; $no.DialogResult = 'Cancel'; $no.Left = 250; $no.Top = 200; $no.Width = 100
    $yes = New-Object System.Windows.Forms.Button; $yes.Text = $(if ($req.allowLabel) { $req.allowLabel } else { 'Allow once' }); $yes.DialogResult = 'OK'; $yes.Left = 360; $yes.Top = 200; $yes.Width = 100
    $f.Controls.AddRange(@($l, $no, $yes)); $f.AcceptButton = $no; $f.CancelButton = $no
    Out-Json @{ ok = ($f.ShowDialog() -eq 'OK') }
  }
  'watch' {
    Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Diagnostics;
public static class W {
  public delegate IntPtr Proc(int n, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, Proc f, IntPtr mod, uint tid);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string n);
  static Proc kp = K, mp = M; static long lastEsc = 0, lastMouse = 0;
  public static void Start() { var m = GetModuleHandle(null); SetWindowsHookEx(13, kp, m, 0); SetWindowsHookEx(14, mp, m, 0); }
  static IntPtr K(int n, IntPtr w, IntPtr l) {
    if (n >= 0 && (int)w == 0x0100) {
      int vk = Marshal.ReadInt32(l); long extra = Marshal.ReadIntPtr(l, 16).ToInt64();
      if (extra != 0x4A415256) {
        long now = Environment.TickCount64;
        if (vk == 0x1B) { if (now - lastEsc < 700) { Console.WriteLine("{\"t\":\"stop\"}"); lastEsc = 0; } else lastEsc = now; }
        Console.WriteLine("{\"t\":\"input\",\"kind\":\"key\"}");
      }
    }
    return CallNextHookEx(IntPtr.Zero, n, w, l);
  }
  static IntPtr M(int n, IntPtr w, IntPtr l) {
    if (n >= 0) { long extra = Marshal.ReadIntPtr(l, 16).ToInt64(); long now = Environment.TickCount64;
      if (extra != 0x4A415256 && now - lastMouse > 500) { lastMouse = now; Console.WriteLine("{\"t\":\"input\",\"kind\":\"mouse\"}"); } }
    return CallNextHookEx(IntPtr.Zero, n, w, l);
  }
}
"@
    [W]::Start(); Write-Output '{"t":"ready"}'; [System.Windows.Forms.Application]::Run()
  }
  default { Fail "Unknown command $Command." }
}
