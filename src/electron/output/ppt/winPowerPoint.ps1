# FreeShow connector for PowerPoint on Windows.
# One JSON object per line in each direction: request {id, cmd, args}, response {id, ok, result|error}.
# Responses carry the request id, so one lost or late line cannot shift the answers of later calls.
# Output is UTF-8 without BOM, so quotes, accents and emoji in titles and notes arrive intact.
$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)
# Started hidden with piped stdio there is no console, and the console encoding setters can throw: they are only a courtesy.
# The real work goes through explicit UTF-8 streams on stdin and stdout.
try { [Console]::InputEncoding = $utf8 } catch {}
try { [Console]::OutputEncoding = $utf8 } catch {}
try { $OutputEncoding = $utf8 } catch {}
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$writer = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$writer.AutoFlush = $true

Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace FreeShow -Name Win32 -MemberDefinition @"
public delegate bool EnumProc(System.IntPtr hWnd, System.IntPtr lParam);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc proc, System.IntPtr lParam);
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] public static extern int GetClassName(System.IntPtr hWnd, System.Text.StringBuilder text, int count);
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr hWnd, System.Text.StringBuilder text, int count);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint pid);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
// "pid|class|title" of every top level window, so PowerShell does not need a delegate
public static System.Collections.Generic.List<string> Windows() {
    var list = new System.Collections.Generic.List<string>();
    EnumWindows(delegate (System.IntPtr hWnd, System.IntPtr lParam) {
        var cls = new System.Text.StringBuilder(256);
        GetClassName(hWnd, cls, 256);
        var title = new System.Text.StringBuilder(512);
        GetWindowText(hWnd, title, 512);
        uint pid;
        GetWindowThreadProcessId(hWnd, out pid);
        list.Add(pid + "|" + cls + "|" + title);
        return true;
    }, System.IntPtr.Zero);
    return list;
}
"@
# physical pixel coordinates, the same as Electron's screen.dipToScreenRect
try { [void][FreeShow.Win32]::SetProcessDPIAware() } catch {}

$script:app = $null
$script:deck = $null

# The app object that boot or open created is used for every command. Only when none is held (a new process after a restart of
# this script) a running PowerPoint is attached to; nothing here starts PowerPoint except boot.
function Get-App {
    if ($script:app) {
        try { $null = $script:app.Name; return $script:app } catch { $script:app = $null }
    }
    try { $script:app = [System.Runtime.InteropServices.Marshal]::GetActiveObject("PowerPoint.Application") } catch { $script:app = $null }
    return $script:app
}

# our own presentation, never ActivePresentation: the kept handle, else the open one with this full name
function Get-Deck([string]$path) {
    if ($script:deck) {
        try { $null = $script:deck.FullName; return $script:deck } catch { $script:deck = $null }
    }
    if ($path) {
        $app = Get-App
        if (-not $app) { throw "application still not running" }
        foreach ($presentation in $app.Presentations) {
            if ([string]::Equals($presentation.FullName, $path, [System.StringComparison]::OrdinalIgnoreCase)) {
                $script:deck = $presentation
                return $presentation
            }
        }
    }
    throw "Presentation not loaded"
}

function Get-View($deck) {
    try { return $deck.SlideShowWindow.View } catch { throw "Slideshow not playing" }
}

function Get-Text($text) {
    return ([string]$text) -replace "\s+", " "
}

# The caption of the slide show window of our copy. SlideShowWindow.HWND reads 0 from PowerShell and Caption is empty, so the window
# is found by class PPTFrameClass, owner process POWERPNT, and a title like "PowerPoint Slide Show - [<our copy>...": the editor window
# of the same copy has no "[" right before the file name.
function Get-Caption($deck) {
    try {
        $name = [System.IO.Path]::GetFileNameWithoutExtension([string]$deck.FullName)
        $pattern = "- \[" + [regex]::Escape($name)
        $owners = @{}
        foreach ($process in (Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)) { $owners[[uint32]$process.Id] = $true }
        foreach ($entry in [FreeShow.Win32]::Windows()) {
            $parts = $entry.Split("|", 3)
            if ($parts.Count -lt 3 -or $parts[1] -ne "PPTFrameClass") { continue }
            if (-not $owners.ContainsKey([uint32]$parts[0])) { continue }
            if ($parts[2] -match $pattern) { return $parts[2] }
        }
    } catch {}
    return ""
}

# the display whose area holds the middle of this rectangle (x, y, width, height in physical pixels): its device name, like \\.\DISPLAY3
function Invoke-Command-DisplayFor($x, $y, $width, $height) {
    $centerX = [int]$x + [int]([int]$width / 2)
    $centerY = [int]$y + [int]([int]$height / 2)
    foreach ($screen in [System.Windows.Forms.Screen]::AllScreens) {
        if ($screen.Bounds.Contains($centerX, $centerY)) { return $screen.DeviceName }
    }
    return $null
}

$script:optionsKey = "HKCU:\Software\Microsoft\Office\16.0\PowerPoint\Options"

# PowerPoint's slideshow monitor: returns the value it had, so the caller can put it back
function Invoke-Command-SetDisplay($device) {
    $previous = $null
    try { $previous = (Get-ItemProperty -Path $script:optionsKey -Name DisplayMonitor -ErrorAction Stop).DisplayMonitor } catch {}
    if (-not (Test-Path $script:optionsKey)) { New-Item -Path $script:optionsKey -Force | Out-Null }
    Set-ItemProperty -Path $script:optionsKey -Name DisplayMonitor -Value ([string]$device) -Type String
    return @{ previous = $previous }
}

# an empty value removes the setting again (PowerPoint had none before)
function Invoke-Command-RestoreDisplay($previous) {
    if (-not (Test-Path $script:optionsKey)) { return "ok" }
    if ($previous) { Set-ItemProperty -Path $script:optionsKey -Name DisplayMonitor -Value ([string]$previous) -Type String }
    else { Remove-ItemProperty -Path $script:optionsKey -Name DisplayMonitor -ErrorAction SilentlyContinue }
    return "ok"
}

function Invoke-Command-Boot {
    # New-Object attaches to a running PowerPoint or starts one; the object is kept for every later command
    if (-not $script:app) { $script:app = New-Object -ComObject PowerPoint.Application }
    $script:app.Visible = -1
    return "ok"
}

function Invoke-Command-Open($path) {
    $null = Invoke-Command-Boot
    $app = $script:app
    # ReadOnly, no Untitled copy, with a window; the handle is kept for every later command
    $script:deck = $app.Presentations.Open($path, -1, 0, -1)
    return $script:deck.FullName
}

function Invoke-Command-Start($path) {
    $deck = Get-Deck $path
    $settings = $deck.SlideShowSettings
    $settings.RangeType = 1
    # ppShowTypeSpeaker = 1: a normal full screen show on the monitor chosen in Options, no Presenter View
    $settings.ShowType = 1
    $settings.ShowPresenterView = 0
    # a changed setting would ask "Save your changes?" when the show ends and block COM
    $deck.Saved = -1
    $null = $settings.Run()
    return "ok"
}

# one of PowerPoint's own states for the slide show: 1 running, 5 done (the end screen)
function Invoke-Command-Stat($path) {
    $app = Get-App
    if (-not $app) {
        # closed only when no PowerPoint process exists at all; a running one we cannot attach to yet is an error, so the caller's
        # recovery window decides instead of ending the session
        if (Get-Process -Name POWERPNT -ErrorAction SilentlyContinue) { throw "not attached" }
        return @{ state = "closed"; position = 0; slides = 0 }
    }
    # not attachable (a new process that cannot find our presentation yet) is an error, not "closed": the caller's recovery window decides
    $deck = Get-Deck $path

    $slides = 0
    try { $slides = $deck.Slides.Count } catch { $script:deck = $null; return @{ state = "closed"; position = 0; slides = 0 } }

    $view = $null
    try { $view = $deck.SlideShowWindow.View } catch {}
    if ($view) {
        $position = 0; $viewState = 0
        try { $position = [int]$view.CurrentShowPosition; $viewState = [int]$view.State } catch {}
        # the end screen is position slides + 1 with State 5 and the window stays open; position 0 is a transition (about 1.7 s)
        $ended = ($viewState -eq 5 -or $position -gt $slides)
        $click = $null; $clicks = $null
        try { $clicks = [int]$view.GetClickCount(); $click = [int]$view.GetClickIndex() } catch {}
        return @{ state = "viewing"; position = $position; slides = $slides; click = $click; clicks = $clicks; ended = $ended; transitioning = (-not $ended -and $position -eq 0); caption = (Get-Caption $deck) }
    }

    # no show: nothing is left to save (a show that ended or was stopped changes the file's state)
    try { $deck.Saved = -1 } catch {}
    $position = 1
    try { $position = $app.ActiveWindow.Selection.SlideRange.SlideIndex } catch {}
    return @{ state = "editing"; position = $position; slides = $slides }
}

function Invoke-Command-Info($path) {
    $deck = Get-Deck $path
    $titles = New-Object System.Collections.ArrayList
    $notes = New-Object System.Collections.ArrayList
    foreach ($slide in $deck.Slides) {
        $title = ""
        foreach ($shape in $slide.Shapes) {
            # msoPlaceholder = 14, ppPlaceholderTitle = 1, ppPlaceholderCenterTitle = 3
            if ($shape.Type -eq 14 -and ($shape.PlaceholderFormat.Type -eq 1 -or $shape.PlaceholderFormat.Type -eq 3) -and $shape.HasTextFrame -and $shape.TextFrame.HasText) {
                $title = (Get-Text $shape.TextFrame.TextRange.Text).Trim()
                break
            }
        }
        [void]$titles.Add($title)

        $note = ""
        foreach ($shape in $slide.NotesPage.Shapes) {
            # ppPlaceholderBody = 2: the speaker notes, not the slide number or the slide image
            if ($shape.Type -eq 14 -and $shape.PlaceholderFormat.Type -eq 2 -and $shape.HasTextFrame -and $shape.TextFrame.HasText) {
                $note += (([string]$shape.TextFrame.TextRange.Text) -replace "\r\n|\r|\v", "`n").Trim() + "`n"
            }
        }
        [void]$notes.Add($note.Trim())
    }
    # explicit string arrays: PowerShell 5.1 turns a one element array into a scalar
    return @{ titles = [string[]]$titles.ToArray(); notes = [string[]]$notes.ToArray() }
}

# One slide of OUR presentation as a PNG (the slide's final state, no click animation progress), width 960 and the height of the
# slide's own aspect ratio. One slide per request, so no other command waits long.
function Invoke-Command-Export($path, $index, $outFile) {
    $deck = Get-Deck $path
    $width = 960
    $height = [int][math]::Round($width * [double]$deck.PageSetup.SlideHeight / [double]$deck.PageSetup.SlideWidth)
    $folder = [System.IO.Path]::GetDirectoryName([string]$outFile)
    if (-not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Path $folder -Force | Out-Null }
    $deck.Slides.Item([int]$index).Export([string]$outFile, "PNG", $width, $height)
    return @{ path = [string]$outFile; width = $width; height = $height }
}

function Invoke-Command-Next($path) { (Get-View (Get-Deck $path)).Next(); return "ok" }
function Invoke-Command-Previous($path) { (Get-View (Get-Deck $path)).Previous(); return "ok" }
function Invoke-Command-Stop($path) { (Get-View (Get-Deck $path)).Exit(); return "ok" }

# only our own copy is closed (the copy is never worth saving)
function Invoke-Command-Close($path) {
    $deck = Get-Deck $path
    $deck.Saved = -1
    $deck.Close()
    $script:deck = $null
    return "ok"
}

while ($true) {
    $line = $reader.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim() -eq "") { continue }

    $id = $null
    try {
        $request = $line | ConvertFrom-Json
        $id = $request.id
        $path = ""
        if ($request.args -and $request.args.Count -gt 0) { $path = [string]$request.args[0] }

        $result = switch ($request.cmd) {
            "boot" { Invoke-Command-Boot }
            "open" { Invoke-Command-Open $path }
            "start" { Invoke-Command-Start $path }
            "next" { Invoke-Command-Next $path }
            "previous" { Invoke-Command-Previous $path }
            "stop" { Invoke-Command-Stop $path }
            "stat" { Invoke-Command-Stat $path }
            "info" { Invoke-Command-Info $path }
            "close" { Invoke-Command-Close $path }
            "displayFor" { Invoke-Command-DisplayFor $request.args[0] $request.args[1] $request.args[2] $request.args[3] }
            "export" { Invoke-Command-Export $path $request.args[1] $request.args[2] }
            "setDisplay" { Invoke-Command-SetDisplay $path }
            "restoreDisplay" { Invoke-Command-RestoreDisplay $path }
            default { throw "Unknown command: $($request.cmd)" }
        }
        $response = @{ id = $id; ok = $true; result = $result }
    } catch {
        $response = @{ id = $id; ok = $false; error = [string]$_.Exception.Message }
    }
    $writer.WriteLine((ConvertTo-Json -InputObject $response -Compress -Depth 5))
}
