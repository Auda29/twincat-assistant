param(
    [int]$Page = 1,
    [int]$MaxDimension = 1536
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Wait-WinRt($Operation, [type]$ResultType) {
    if ($ResultType) {
        $task = $asTaskOperation.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
        return $task.GetAwaiter().GetResult()
    }
    $task = $asTaskAction.Invoke($null, @($Operation))
    $task.Wait()
}

function Render-PdfPage {
    if ($MaxDimension -lt 256 -or $MaxDimension -gt 2048) {
        return @{ ok = $false; code = 'pdf_render_unavailable' }
    }

    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $pdfType = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]
    $streamType = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
    $optionsType = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType=WindowsRuntime]
    $encoderType = [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
    $asTaskMethods = [System.WindowsRuntimeSystemExtensions].GetMethods() |
        Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Length -eq 1 }
    $asTaskOperation = $asTaskMethods | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }
    $asTaskAction = $asTaskMethods | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' }

    $stdin = [Console]::OpenStandardInput()
    $source = $streamType::new()
    $output = $null
    $pdfPage = $null
    try {
        $sourceStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStream($source)
        $buffer = New-Object byte[] 65536
        $total = 0
        while (($count = $stdin.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $total += $count
            if ($total -gt 25MB) { return @{ ok = $false; code = 'pdf_input_limit' } }
            $sourceStream.Write($buffer, 0, $count)
        }
        $sourceStream.Flush()
        $source.Seek(0)
        try {
            $document = Wait-WinRt ($pdfType::LoadFromStreamAsync($source)) $pdfType
        } catch {
            # WinRT reports ERROR_WRONG_PASSWORD as HRESULT 0x8007052B.
            for ($exception = $_.Exception; $exception; $exception = $exception.InnerException) {
                if ($exception.HResult -eq -2147023573) { return @{ ok = $false; code = 'pdf_encrypted' } }
            }
            return @{ ok = $false; code = 'pdf_render_unavailable' }
        }
        if ($document.IsPasswordProtected) { return @{ ok = $false; code = 'pdf_encrypted' } }
        $pageCount = $document.PageCount
        if ($Page -lt 1 -or $Page -gt $pageCount) {
            return @{ ok = $false; code = 'page_out_of_range'; pageCount = $pageCount }
        }

        $pdfPage = $document.GetPage($Page - 1)
        $size = $pdfPage.Size
        $scale = [Math]::Min(2.0, $MaxDimension / [Math]::Max($size.Width, $size.Height))
        $options = $optionsType::new()
        $options.DestinationWidth = [Math]::Max(1, [Math]::Round($size.Width * $scale))
        $options.DestinationHeight = [Math]::Max(1, [Math]::Round($size.Height * $scale))
        $options.BitmapEncoderId = $encoderType::PngEncoderId
        $output = $streamType::new()
        Wait-WinRt ($pdfPage.RenderToStreamAsync($output, $options))
        if ($output.Size -gt 3MB) { return @{ ok = $false; code = 'png_size_limit' } }
        if ($output.Size -lt 33) { return @{ ok = $false; code = 'pdf_render_unavailable' } }
        $output.Seek(0)
        $reader = [System.IO.BinaryReader]::new([System.IO.WindowsRuntimeStreamExtensions]::AsStream($output))
        $png = $reader.ReadBytes([int]$output.Size)
        return @{
            ok = $true; page = $Page; pageCount = $pageCount; mimeType = 'image/png'
            width = [System.Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($png, 16))
            height = [System.Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($png, 20))
            dataBase64 = [Convert]::ToBase64String($png)
        }
    } finally {
        if ($pdfPage) { $pdfPage.Dispose() }
        if ($output) { $output.Dispose() }
        $source.Dispose()
        $stdin.Dispose()
    }
}

try {
    $result = Render-PdfPage
} catch {
    $result = @{ ok = $false; code = 'pdf_render_unavailable' }
}
[Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress))
