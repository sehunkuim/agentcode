param([string]$Destination)
Add-Type -AssemblyName System.Drawing
$frames = foreach ($size in 16,24,32,48,64,128,256) {
    $bitmap = New-Object System.Drawing.Bitmap($size,$size)
    $gfx = [System.Drawing.Graphics]::FromImage($bitmap)
    $gfx.SmoothingMode = 'AntiAlias'
    $gfx.ScaleTransform($size / 64.0, $size / 64.0)
    $shape = New-Object System.Drawing.Drawing2D.GraphicsPath
    $shape.AddArc(1,1,28,28,180,90)
    $shape.AddArc(35,1,28,28,270,90)
    $shape.AddArc(35,35,28,28,0,90)
    $shape.AddArc(1,35,28,28,90,90)
    $shape.CloseFigure()
    $bg = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#131b2e'))
    $accent = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#b59aff'))
    $stroke = New-Object System.Drawing.Pen([System.Drawing.ColorTranslator]::FromHtml('#78dcff'),6)
    $stroke.StartCap='Round'
    $stroke.EndCap='Round'
    $stroke.LineJoin='Round'
    $gfx.FillPath($bg,$shape)
    $gfx.DrawLines($stroke,[System.Drawing.Point[]]@([System.Drawing.Point]::new(14,46),[System.Drawing.Point]::new(31,17),[System.Drawing.Point]::new(48,46)))
    $gfx.DrawLine($stroke,26,40,44,40)
    $gfx.FillEllipse($accent,44,13,10,10)
    $bytes = New-Object System.IO.MemoryStream
    $bitmap.Save($bytes,[System.Drawing.Imaging.ImageFormat]::Png)
    [pscustomobject]@{Size=$size;Bytes=$bytes.ToArray()}
    foreach($obj in $bytes,$stroke,$bg,$accent,$shape,$gfx,$bitmap){$obj.Dispose()}
}
$writer = [System.IO.BinaryWriter]::new([System.IO.File]::Create($Destination))
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$frames.Count)
    $offset = 6+16*$frames.Count
    foreach ($frame in $frames) {
        $writer.Write([byte]($frame.Size % 256))
        $writer.Write([byte]($frame.Size % 256))
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([int]$frame.Bytes.Length)
        $writer.Write([int]$offset)
        $offset += $frame.Bytes.Length
    }
    foreach ($frame in $frames) { $writer.Write([byte[]]$frame.Bytes) }
} finally { $writer.Dispose() }
