param(
  [Parameter(Mandatory = $true)][string]$ExePath,
  [string]$TestDbPath
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Todo2WindowGeometry {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
  public struct Rect { public int Left, Top, Right, Bottom; }

  public static IntPtr FindMainIsland(uint targetPid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hWnd, lParam) => {
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid != targetPid || !IsWindowVisible(hWnd)) return true;
      var sb = new StringBuilder(64);
      if (GetWindowText(hWnd, sb, sb.Capacity) > 0 && sb.ToString() == "todo2") {
        found = hWnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@

$executable = (Resolve-Path -LiteralPath $ExePath).Path
if ($TestDbPath) { $env:TODO2_DB = $TestDbPath }
$process = Start-Process -FilePath $executable -PassThru
try {
  $hwnd = [IntPtr]::Zero
  $deadline = (Get-Date).AddSeconds(15)
  while ($hwnd -eq [IntPtr]::Zero -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
    $hwnd = [Todo2WindowGeometry]::FindMainIsland([uint32]$process.Id)
  }
  if ($hwnd -eq [IntPtr]::Zero) { throw "todo2 窗口未在 15 秒内出现" }
  Start-Sleep -Milliseconds 600

  $rect = New-Object Todo2WindowGeometry+Rect
  if (-not [Todo2WindowGeometry]::GetWindowRect($hwnd, [ref]$rect)) { throw "无法读取窗口几何" }
  $scale = [Todo2WindowGeometry]::GetDpiForWindow($hwnd) / 96.0
  $work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  $expectedWidth = [math]::Round(380 * $scale)
  $expectedHeight = [math]::Round(64 * $scale)
  $expectedTopGap = [math]::Round(8 * $scale)
  $center = ($rect.Left + $rect.Right) / 2
  $workCenter = $work.Left + $work.Width / 2
  Write-Output "窗口: $width x $height 像素；DPI 比例: $scale；位置: $($rect.Left),$($rect.Top)"
  if ([math]::Abs($width - $expectedWidth) -gt 2 -or [math]::Abs($height - $expectedHeight) -gt 2) { throw "首启尺寸不符：期望 380 x 64 逻辑像素" }
  if ([math]::Abs($center - $workCenter) -gt 2) { throw "窗口未在主显示器工作区水平居中" }
  if ([math]::Abs(($rect.Top - $work.Top) - $expectedTopGap) -gt 2) { throw "顶部留白不是 8 逻辑像素" }
  Write-Output "PASS：首启几何符合 380 x 64、顶部居中、留白 8"
} finally {
  if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
}