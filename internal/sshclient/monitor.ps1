$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
while ($null -ne [Console]::ReadLine()) {
    $os = Get-CimInstance Win32_OperatingSystem
    if ($os) {
        "uptime $([long]((Get-Date) - $os.LastBootUpTime).TotalMilliseconds / 1000)"
        "mem $([long]$os.TotalVisibleMemorySize * 1024) $([long]$os.FreePhysicalMemory * 1024) 0 0"
    }
    $cpu = Get-CimInstance Win32_PerfRawData_PerfOS_Processor -Filter "Name='_Total'"
    if ($cpu) { "cpu $($cpu.Timestamp_Sys100NS) $($cpu.PercentIdleTime) $([Environment]::ProcessorCount)" }
    Get-NetAdapterStatistics | ForEach-Object { "net $($_.ReceivedBytes) $($_.SentBytes) $($_.Name)" }
    $disk = Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
    if ($disk) { "io $($disk.DiskReadBytesPersec) $($disk.DiskWriteBytesPersec)" }
    Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {
        "disk $($_.Size) $($_.Size - $_.FreeSpace) $($_.FreeSpace) $($_.DeviceID)"
    }
    if (Get-Command nvidia-smi.exe) {
        nvidia-smi.exe --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits |
            ForEach-Object { "gpu $_" }
    }
    "end"
}
