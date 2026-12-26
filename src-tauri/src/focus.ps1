$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class VyraFocus {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
    public static uint Active() {
        uint process;
        GetWindowThreadProcessId(GetForegroundWindow(),out process);
        return process;
    }
}
"@
$previous=0
$path=''
while ($null -ne [Console]::ReadLine()) {
    $idNow=[VyraFocus]::Active()
    if($idNow -ne $previous){
        $path=''
        if($idNow){
            try{
                $process=[Diagnostics.Process]::GetProcessById($idNow)
                try{$path=$process.MainModule.FileName}finally{$process.Dispose()}
            }catch{}
        }
        $previous=$idNow
    }
    [Console]::WriteLine($path)
}
