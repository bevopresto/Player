# Switches the screen to a refresh rate that suits a film, and puts it back afterwards.
#
# video.js starts this just before a film and keeps it running while the film plays.
# It prints one line to say what it did, then waits. When video.js closes its end (or says "restore"),
# or if the helper dies, this puts the screen back exactly as it was and quits.
#
# Windows lists 23.976 Hz as "23", 29.97 as "29" and 59.94 as "59" (it drops the decimals), so the
# film speed 23.976 is looked up as 23, 24.000 as 24, and so on.
#
# Output lines:  CHANGED <old>-><new> <width>x<height>   |   UNCHANGED <reason>   |   ERROR <message>
param(
  [string]$Fps = '24',       # the film's speed, e.g. 23.976
  [string]$Device = ''       # screen name like \\.\DISPLAY1 ; empty = the main screen
)

$ErrorActionPreference = 'Stop'
# Any surprise is reported as one plain line instead of a silent stop.
trap { Write-Output "ERROR $($_.Exception.Message)"; exit 1 }
$inv = [System.Globalization.CultureInfo]::InvariantCulture

try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DispMode {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion;
    public short dmDriverVersion;
    public short dmSize;
    public short dmDriverExtra;
    public int dmFields;
    public int dmPositionX;
    public int dmPositionY;
    public int dmDisplayOrientation;
    public int dmDisplayFixedOutput;
    public short dmColor;
    public short dmDuplex;
    public short dmYResolution;
    public short dmTTOption;
    public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels;
    public int dmBitsPerPel;
    public int dmPelsWidth;
    public int dmPelsHeight;
    public int dmDisplayFlags;
    public int dmDisplayFrequency;
    public int dmICMMethod;
    public int dmICMIntent;
    public int dmMediaType;
    public int dmDitherType;
    public int dmReserved1;
    public int dmReserved2;
    public int dmPanningWidth;
    public int dmPanningHeight;
  }
  [DllImport("user32.dll", CharSet = CharSet.Ansi)]
  public static extern bool EnumDisplaySettings(string deviceName, int modeNum, ref DEVMODE devMode);
  [DllImport("user32.dll", CharSet = CharSet.Ansi)]
  public static extern int ChangeDisplaySettingsEx(string deviceName, ref DEVMODE devMode, IntPtr hwnd, int flags, IntPtr lParam);
  public static DEVMODE Blank() {
    DEVMODE d = new DEVMODE();
    d.dmDeviceName = new string(' ', 32);
    d.dmFormName = new string(' ', 32);
    d.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
    return d;
  }
}
"@
} catch {
  Write-Output "ERROR could not prepare the screen switcher: $($_.Exception.Message)"
  exit 1
}

$ENUM_CURRENT = -1
$CDS_TEST = 0x2
$CDS_FULLSCREEN = 0x4          # a temporary change: Windows also undoes it by itself if this program is closed
$INTERLACED = 0x2

# Which screen? The one named in config.json, else the main screen by the name Windows gives it (\\.\DISPLAY1).
# ([NullString]::Value is the last resort: a true "no name", which PowerShell would otherwise turn into an empty one.)
$candidates = New-Object System.Collections.ArrayList
if ($Device -ne '') {
  [void]$candidates.Add($Device)
} else {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $primary = [System.Windows.Forms.Screen]::PrimaryScreen.DeviceName
    if ($primary) { [void]$candidates.Add($primary) }
  } catch { }
}
[void]$candidates.Add([NullString]::Value)
$dev = $null
$orig = $null
foreach ($c in $candidates) {
  $probe = [DispMode]::Blank()
  if ([DispMode]::EnumDisplaySettings($c, $ENUM_CURRENT, [ref]$probe)) { $dev = $c; $orig = $probe; break }
}
if ($null -eq $orig) {
  $names = ($candidates | ForEach-Object { "'$_'" }) -join ', '
  Write-Output "ERROR could not read the current screen mode (tried $names; record size $([System.Runtime.InteropServices.Marshal]::SizeOf([type][DispMode+DEVMODE])))"
  exit 1
}
$curHz = $orig.dmDisplayFrequency

# Which refresh rates suit this film? Its own speed first (23.976 -> 23), then doubles and triples (47, 71),
# then the rounded-up versions (24, 48, 72) as a near match.
$f = 24.0
[void][double]::TryParse($Fps, [System.Globalization.NumberStyles]::Float, $inv, [ref]$f)
if ($f -lt 10 -or $f -gt 120) { Write-Output "UNCHANGED odd film speed ($Fps)"; exit 0 }
$wanted = New-Object System.Collections.Generic.List[int]
foreach ($k in 1, 2, 3, 4) {
  $v = [int][math]::Floor($f * $k + 0.0001)
  if ($v -le 144 -and -not $wanted.Contains($v)) { $wanted.Add($v) }
}
foreach ($k in 1, 2, 3, 4) {
  $v = [int][math]::Round($f * $k)
  if ($v -le 144 -and -not $wanted.Contains($v)) { $wanted.Add($v) }
}

# Already on a suitable rate? Then there is nothing to do.
if ($wanted.Contains($curHz)) {
  Write-Output "UNCHANGED already at $curHz Hz"
  # keep running anyway so video.js has one simple way of working
} else {
  # Every mode at the same size and depth, not interlaced.
  $modes = @{}
  for ($i = 0; $i -lt 2000; $i++) {
    $m = [DispMode]::Blank()
    if (-not [DispMode]::EnumDisplaySettings($dev, $i, [ref]$m)) { break }
    if ($m.dmPelsWidth -eq $orig.dmPelsWidth -and $m.dmPelsHeight -eq $orig.dmPelsHeight -and $m.dmBitsPerPel -eq $orig.dmBitsPerPel -and (($m.dmDisplayFlags -band $INTERLACED) -eq 0)) {
      if (-not $modes.ContainsKey($m.dmDisplayFrequency)) { $modes[$m.dmDisplayFrequency] = $m }
    }
  }
  $chosen = $null
  foreach ($hz in $wanted) { if ($modes.ContainsKey($hz)) { $chosen = $modes[$hz]; break } }
  if ($null -eq $chosen) {
    $have = ($modes.Keys | Sort-Object) -join ', '
    Write-Output "UNCHANGED no suitable mode at $($orig.dmPelsWidth)x$($orig.dmPelsHeight) (it offers: $have)"
  } else {
    $test = [DispMode]::ChangeDisplaySettingsEx($dev, [ref]$chosen, [IntPtr]::Zero, $CDS_TEST, [IntPtr]::Zero)
    if ($test -ne 0) {
      Write-Output "UNCHANGED Windows would not accept $($chosen.dmDisplayFrequency) Hz (code $test)"
    } else {
      $res = [DispMode]::ChangeDisplaySettingsEx($dev, [ref]$chosen, [IntPtr]::Zero, $CDS_FULLSCREEN, [IntPtr]::Zero)
      if ($res -eq 0) {
        Write-Output "CHANGED $curHz->$($chosen.dmDisplayFrequency) $($orig.dmPelsWidth)x$($orig.dmPelsHeight)"
      } else {
        Write-Output "UNCHANGED the change failed (code $res)"
      }
    }
  }
}
[Console]::Out.Flush()

# Wait until video.js says the film is over (or stops talking), then put everything back.
try {
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line -or $line.Trim() -eq 'restore') { break }
  }
} catch { }

$back = [DispMode]::Blank()
if ([DispMode]::EnumDisplaySettings($dev, $ENUM_CURRENT, [ref]$back) -and $back.dmDisplayFrequency -ne $curHz) {
  [void][DispMode]::ChangeDisplaySettingsEx($dev, [ref]$orig, [IntPtr]::Zero, 0, [IntPtr]::Zero)
  Write-Output "RESTORED $curHz"
} else {
  Write-Output 'RESTORED nothing to undo'
}
[Console]::Out.Flush()
