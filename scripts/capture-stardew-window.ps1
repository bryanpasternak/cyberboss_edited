param(
  [Parameter(Mandatory = $true)]
  [int]$ProcessId,

  [Parameter(Mandatory = $false)]
  [int]$Port = 0,

  [Parameter(Mandatory = $false)]
  [string]$WindowTitleMarker = '',

  [Parameter(Mandatory = $true)]
  [string]$OutputPath
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class CyberbossStardewWindow {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint flags);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int maxCount);

    public static IntPtr FindVisibleWindowForProcess(int processId) {
        IntPtr selected = IntPtr.Zero;
        EnumWindows((hWnd, lParam) => {
            uint owner;
            GetWindowThreadProcessId(hWnd, out owner);
            if (owner != (uint)processId || !IsWindowVisible(hWnd)) {
                return true;
            }
            var title = new System.Text.StringBuilder(512);
            GetWindowText(hWnd, title, title.Capacity);
            if (title.ToString().IndexOf("Stardew Valley", StringComparison.OrdinalIgnoreCase) >= 0) {
                selected = hWnd;
                return false;
            }
            if (selected == IntPtr.Zero) {
                selected = hWnd;
            }
            return true;
        }, IntPtr.Zero);
        return selected;
    }

    public static IntPtr FindVisibleWindowByTitle(string marker) {
        if (String.IsNullOrWhiteSpace(marker)) {
            return IntPtr.Zero;
        }
        IntPtr selected = IntPtr.Zero;
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) {
                return true;
            }
            var title = new System.Text.StringBuilder(512);
            GetWindowText(hWnd, title, title.Capacity);
            if (title.ToString().IndexOf(marker, StringComparison.OrdinalIgnoreCase) >= 0) {
                selected = hWnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return selected;
    }

    public static string ReadWindowTitle(IntPtr hWnd) {
        var title = new System.Text.StringBuilder(512);
        GetWindowText(hWnd, title, title.Capacity);
        return title.ToString();
    }
}
'@

[CyberbossStardewWindow]::SetProcessDPIAware() | Out-Null

$process = Get-Process -Id $ProcessId -ErrorAction Stop
$process.Refresh()
$windowHandle = [CyberbossStardewWindow]::FindVisibleWindowForProcess($process.Id)
if ($windowHandle -eq [IntPtr]::Zero -and -not [string]::IsNullOrWhiteSpace($WindowTitleMarker)) {
  $windowHandle = [CyberbossStardewWindow]::FindVisibleWindowByTitle($WindowTitleMarker)
}
if ($windowHandle -eq [IntPtr]::Zero) {
  throw "The Stardew instance on port $Port has no game window"
}
if (-not [CyberbossStardewWindow]::IsWindowVisible($windowHandle)) {
  throw "Susu's Stardew window is not visible"
}
if ([CyberbossStardewWindow]::IsIconic($windowHandle)) {
  throw "Susu's Stardew window is minimized"
}

$rect = New-Object CyberbossStardewWindow+RECT
if (-not [CyberbossStardewWindow]::GetClientRect($windowHandle, [ref]$rect)) {
  throw "Could not read Susu's Stardew client area"
}
$origin = New-Object CyberbossStardewWindow+POINT
$origin.X = 0
$origin.Y = 0
if (-not [CyberbossStardewWindow]::ClientToScreen($windowHandle, [ref]$origin)) {
  throw "Could not locate Susu's Stardew client area"
}

$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top
if ($width -le 0 -or $height -le 0) {
  throw "Susu's Stardew client area is empty"
}

$resolvedOutput = [System.IO.Path]::GetFullPath($OutputPath)
$outputDirectory = [System.IO.Path]::GetDirectoryName($resolvedOutput)
[System.IO.Directory]::CreateDirectory($outputDirectory) | Out-Null

$bitmap = New-Object System.Drawing.Bitmap($width, $height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$captureMode = 'screen-copy'
try {
  if ([CyberbossStardewWindow]::GetForegroundWindow() -eq $windowHandle) {
    $graphics.CopyFromScreen($origin.X, $origin.Y, 0, 0, $bitmap.Size)
  }
  else {
    $captureMode = 'print-window'
    $hdc = $graphics.GetHdc()
    try {
      $printed = [CyberbossStardewWindow]::PrintWindow($windowHandle, $hdc, 3)
    }
    finally {
      $graphics.ReleaseHdc($hdc)
    }
    if (-not $printed) {
      $captureMode = 'screen-copy-fallback'
      $graphics.CopyFromScreen($origin.X, $origin.Y, 0, 0, $bitmap.Size)
    }
  }
  $bitmap.Save($resolvedOutput, [System.Drawing.Imaging.ImageFormat]::Png)
}
finally {
  $graphics.Dispose()
  $bitmap.Dispose()
}

[pscustomobject]@{
  ok = $true
  filePath = $resolvedOutput
  port = $Port
  processId = $process.Id
  processName = $process.ProcessName
  windowTitle = [CyberbossStardewWindow]::ReadWindowTitle($windowHandle)
  width = $width
  height = $height
  captureMode = $captureMode
  capturedAt = [DateTimeOffset]::Now.ToString('o')
} | ConvertTo-Json -Compress
