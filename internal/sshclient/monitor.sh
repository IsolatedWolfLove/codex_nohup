# Read one sample per request. Never poll on the remote host by itself.
export LC_ALL=C
# A slow filesystem or GPU driver should not hold up CPU and memory samples.
bounded() {
    if command -v timeout >/dev/null 2>&1; then
        timeout -k 1 2 "$@" </dev/null
    else
        "$@" </dev/null
    fi
}
while IFS= read -r request; do
    awk '
      FILENAME == "/proc/uptime" {print "uptime", $1}
      FILENAME == "/proc/loadavg" {print "load", $1, $2, $3}
      $1 == "cpu" {for (i=2; i<=9; i++) total+=$i; idle=$5+$6}
      $1 ~ /^cpu[0-9]+$/ {cores++}
      $1 == "MemTotal:" {mem=$2}
      $1 == "MemAvailable:" {avail=$2}
      $1 == "MemFree:" {free=$2}
      $1 == "Buffers:" {buffers=$2}
      $1 == "Cached:" {cached=$2}
      $1 == "SwapTotal:" {swap=$2}
      $1 == "SwapFree:" {swapfree=$2}
      END {
        if (avail == "") avail=free+buffers+cached
        printf "cpu %.0f %.0f %d\n", total, idle, cores
        printf "mem %.0f %.0f %.0f %.0f\n", mem*1024, avail*1024, swap*1024, swapfree*1024
      }' /proc/uptime /proc/loadavg /proc/stat /proc/meminfo 2>/dev/null
    awk 'NR>2 {sub(/:/, " "); if ($1!="lo" && n++<128) print "net", $2, $10, $1}' /proc/net/dev 2>/dev/null
    awk '$3 ~ /^(sd[a-z]+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme[0-9]+n[0-9]+|mmcblk[0-9]+|dasd[a-z]+)$/ {
       r+=$6; w+=$10; found=1
    } END {if(found) printf "io %.0f %.0f\n", r*512, w*512}' /proc/diskstats 2>/dev/null
    (bounded df -lPk -x tmpfs -x devtmpfs -x squashfs 2>/dev/null || bounded df -Pk / 2>/dev/null) |
      awk 'NR>1 && $2>0 && $6 !~ /^\/(proc|sys|dev)(\/|$)/ && !seen[$1]++ && n++<32 {
        printf "disk %.0f %.0f %.0f ", $2*1024, $3*1024, $4*1024
        for (i=6; i<=NF; i++) printf "%s%s", (i==6 ? "" : " "), $i
        print ""
      }'
    if command -v nvidia-smi >/dev/null 2>&1; then
        bounded nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits </dev/null 2>/dev/null |
          sed 's/^/gpu /'
    fi
    for card in /sys/class/drm/card[0-9]*/device; do
        [ -r "$card/gpu_busy_percent" ] && [ -r "$card/mem_info_vram_total" ] || continue
        label=${card%/device}
        awk -v name="${label##*/}" 'NR==1 {busy=$1} NR==2 {used=$1} NR==3 {
          printf "gpu AMD %s,%s,%.2f,%.2f,N/A,N/A\n", name, busy, used/1048576, $1/1048576
        }' "$card/gpu_busy_percent" "$card/mem_info_vram_used" "$card/mem_info_vram_total" 2>/dev/null
    done
    printf 'end\n'
done
