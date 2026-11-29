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

Add-Type -Namespace FreeShow -Name Win32 -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern int GetWindowText(System.IntPtr hWnd, System.Text.StringBuilder text, int count);
"@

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

function Get-Caption($deck) {
    try {
        $handle = [System.IntPtr]$deck.SlideShowWindow.HWND
        $builder = New-Object System.Text.StringBuilder 512
        [void][FreeShow.Win32]::GetWindowText($handle, $builder, 512)
        return $builder.ToString()
    } catch { return "" }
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
    $settings.ShowPresenterView = 0
    $null = $settings.Run()
    return "ok"
}

function Invoke-Command-Stat($path) {
    $app = Get-App
    if (-not $app) { return @{ state = "closed"; position = 0; slides = 0 } }
    $deck = $null
    try { $deck = Get-Deck $path } catch { return @{ state = "running"; position = 0; slides = 0 } }
    $slides = $deck.Slides.Count

    $view = $null
    try { $view = $deck.SlideShowWindow.View } catch {}
    if ($view) {
        # ppSlideShowDone = 5 is the end screen ("End of slide show, click to exit")
        $ended = ($view.State -eq 5)
        $steps = $null; $click = $null
        try { $steps = $view.GetClickCount(); $click = $view.GetClickIndex() } catch {}
        $position = $null
        if (-not $ended) { $position = $view.CurrentShowPosition }
        return @{ state = "viewing"; position = $position; slides = $slides; steps = $steps; click = $click; ended = $ended; caption = (Get-Caption $deck) }
    }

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
    return @{ titles = @($titles); notes = @($notes) }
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
            default { throw "Unknown command: $($request.cmd)" }
        }
        $response = @{ id = $id; ok = $true; result = $result }
    } catch {
        $response = @{ id = $id; ok = $false; error = [string]$_.Exception.Message }
    }
    $writer.WriteLine(($response | ConvertTo-Json -Compress -Depth 5))
}
