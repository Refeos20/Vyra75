$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
$paths=if ($env:VYRA_PICKED_EXE){$env:VYRA_PICKED_EXE}else{
    Get-Process -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowHandle -ne 0 -and $_.Path} | Select-Object -ExpandProperty Path -Unique
}
$result=@(foreach($path in $paths){
    if(!$path -or $path -notmatch '^[A-Za-z]:\\.*\.exe$'){continue}
    $name=[IO.Path]::GetFileNameWithoutExtension($path)
    $image=''
    try{
        $desc=[Diagnostics.FileVersionInfo]::GetVersionInfo($path).FileDescription
        if($desc){$name=$desc}
        $icon=[Drawing.Icon]::ExtractAssociatedIcon($path)
        $bitmap=$icon.ToBitmap()
        $buffer=[IO.MemoryStream]::new()
        $bitmap.Save($buffer,[Drawing.Imaging.ImageFormat]::Png)
        $image=[Convert]::ToBase64String($buffer.ToArray())
        $bitmap.Dispose()
        $buffer.Dispose()
        $icon.Dispose()
    }catch{}
    [pscustomobject]@{name=$name;path=$path;icon=$image}
})
[Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress))
