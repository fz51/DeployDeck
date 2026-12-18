use chrono::Utc;

use crate::error::{CoreError, CoreResult};
use crate::models::{ServerCheckResult, ServerMetrics};
use crate::ssh::{shell_quote, SshRunner};

/// 执行服务器 SSH 连通性与基础环境体检（OS / Java / Nginx / Docker / systemd / pkctl / 磁盘）
pub async fn check_server(runner: &SshRunner, deploy_root: &str) -> CoreResult<ServerCheckResult> {
    let root = if deploy_root.trim().is_empty() {
        "/opt/prokeeper"
    } else {
        deploy_root.trim().trim_end_matches('/')
    };
    let q_root = shell_quote(root);
    let script = format!(
        r#"
set +e
echo "HOSTNAME=$(hostname)"
echo "OS=$(grep '^PRETTY_NAME=' /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d '"')"
echo "KERNEL=$(uname -sr)"
if command -v java >/dev/null 2>&1; then
  echo "JAVA=$(java -version 2>&1 | head -n 1)"
else
  echo "JAVA=NOT_FOUND"
fi
if command -v nginx >/dev/null 2>&1; then
  echo "NGINX=$(nginx -v 2>&1)"
else
  echo "NGINX=NOT_FOUND"
fi
if command -v docker >/dev/null 2>&1; then
  echo "DOCKER=$(docker --version 2>&1 | head -n 1)"
else
  echo "DOCKER=NOT_FOUND"
fi
if command -v systemctl >/dev/null 2>&1; then
  echo "SYSTEMD=yes"
else
  echo "SYSTEMD=no"
fi
echo "PKCTL=$([ -x {q_root}/bin/pkctl ] && echo installed || echo missing)"
TARGET_DF={q_root}
[ -d "$TARGET_DF" ] || TARGET_DF=/
echo "DISK=$(df -h "$TARGET_DF" | awk 'NR==2 {{print $4 "/" $2 " avail (" $5 " used)"}}')"
"#
    );

    let out = runner.run_script(&script, false, None, None).await?;
    if out.exit_code != 0 {
        return Err(CoreError::Ssh(format!(
            "环境体检失败: {} {}",
            out.stderr.trim(),
            out.stdout.trim()
        )));
    }

    let mut res = ServerCheckResult {
        ok: true,
        hostname: String::new(),
        os: String::new(),
        kernel: String::new(),
        java: String::new(),
        nginx: String::new(),
        docker: String::new(),
        systemd: String::new(),
        pkctl: String::new(),
        disk: String::new(),
        raw: out.stdout.trim().to_string(),
    };

    for line in out.stdout.lines() {
        if let Some((k, v)) = line.split_once('=') {
            let val = v.trim().to_string();
            match k.trim() {
                "HOSTNAME" => res.hostname = val,
                "OS" => res.os = val,
                "KERNEL" => res.kernel = val,
                "JAVA" => res.java = val,
                "NGINX" => res.nginx = val,
                "DOCKER" => res.docker = val,
                "SYSTEMD" => res.systemd = val,
                "PKCTL" => res.pkctl = val,
                "DISK" => res.disk = val,
                _ => {}
            }
        }
    }
    Ok(res)
}

/// 采集服务器实时监控指标（CPU / 内存 / 磁盘 / 负载 / 运行时间 / 监听端口数）
pub async fn collect_metrics(runner: &SshRunner, deploy_root: &str) -> ServerMetrics {
    let srv_id = runner.server().id.clone();
    let mut res = ServerMetrics {
        server_id: srv_id,
        online: false,
        error: None,
        hostname: String::new(),
        uptime: String::new(),
        cpu_cores: 0,
        cpu_percent: 0.0,
        load_1: 0.0,
        load_5: 0.0,
        load_15: 0.0,
        mem_total_mb: 0,
        mem_used_mb: 0,
        mem_percent: 0.0,
        disk_mount: "/".into(),
        disk_total_gb: 0.0,
        disk_used_gb: 0.0,
        disk_avail_gb: 0.0,
        disk_percent: 0.0,
        listening_ports: 0,
        os_name: String::new(),
        ip_addr: String::new(),
        net_rx_kbps: 0.0,
        net_tx_kbps: 0.0,
        collected_at: Utc::now(),
    };

    let root = if deploy_root.trim().is_empty() {
        "/"
    } else {
        deploy_root.trim().trim_end_matches('/')
    };
    let q_root = shell_quote(root);

    let script = format!(
        r#"
set +e
echo "HOSTNAME=$(hostname)"
OS_VAL=$(grep '^PRETTY_NAME=' /etc/os-release 2>/dev/null | head -n 1 | cut -d= -f2- | tr -d '"')
if [ -z "$OS_VAL" ]; then OS_VAL=$(uname -sr 2>/dev/null); fi
echo "OS_NAME=$OS_VAL"
IP_VAL=$(hostname -I 2>/dev/null | awk '{{print $1}}')
if [ -z "$IP_VAL" ]; then IP_VAL=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{{for(i=1;i<=NF;i++) if($i=="src"){{print $(i+1); exit}}}}'); fi
echo "IP_ADDR=$IP_VAL"
echo "UPTIME=$(uptime -p 2>/dev/null || uptime | sed 's/.*up \([^,]*\),.*/\1/')"
echo "CORES=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null || echo 1)"
if [ -r /proc/loadavg ]; then
  echo "LOAD=$(awk '{{print $1","$2","$3}}' /proc/loadavg)"
else
  echo "LOAD=0,0,0"
fi
HAS_STAT=0
HAS_NET=0
if [ -r /proc/stat ]; then
  HAS_STAT=1
  read -r _ u1 n1 s1 i1 w1 q1 sq1 st1 _ < /proc/stat
fi
if [ -r /proc/net/dev ]; then
  HAS_NET=1
  NET1=$(awk 'NR>2 {{gsub(/:/," "); if($1!="lo"){{rx+=$2; tx+=$10}}}} END {{printf "%.0f %.0f", rx+0, tx+0}}' /proc/net/dev 2>/dev/null)
fi
if [ "$HAS_STAT" = "1" ] || [ "$HAS_NET" = "1" ]; then
  sleep 0.25
fi
if [ "$HAS_STAT" = "1" ]; then
  read -r _ u2 n2 s2 i2 w2 q2 sq2 st2 _ < /proc/stat
  t1=$((u1+n1+s1+i1+w1+q1+sq1+st1))
  t2=$((u2+n2+s2+i2+w2+q2+sq2+st2))
  dt=$((t2-t1))
  di=$(( (i2+w2) - (i1+w1) ))
  if [ "$dt" -gt 0 ]; then
    awk -v dt="$dt" -v di="$di" 'BEGIN{{printf "CPU=%.1f\n", (dt-di)*100.0/dt}}'
  else
    echo "CPU=0.0"
  fi
else
  echo "CPU=0.0"
fi
if [ "$HAS_NET" = "1" ]; then
  NET2=$(awk 'NR>2 {{gsub(/:/," "); if($1!="lo"){{rx+=$2; tx+=$10}}}} END {{printf "%.0f %.0f", rx+0, tx+0}}' /proc/net/dev 2>/dev/null)
  read -r rx1 tx1 <<EOF
$NET1
EOF
  read -r rx2 tx2 <<EOF
$NET2
EOF
  awk -v r1="${{rx1:-0}}" -v t1="${{tx1:-0}}" -v r2="${{rx2:-0}}" -v t2="${{tx2:-0}}" 'BEGIN{{dr=r2-r1; if(dr<0) dr=0; dt=t2-t1; if(dt<0) dt=0; printf "NET=%.1f,%.1f\n", (dr/0.25)/1024.0, (dt/0.25)/1024.0}}'
else
  echo "NET=0.0,0.0"
fi
if [ -r /proc/meminfo ]; then
  awk '
    /^MemTotal:/ {{t=$2}}
    /^MemAvailable:/ {{a=$2}}
    /^MemFree:/ {{f=$2}}
    END {{
      if (a == 0) a = f;
      used = t - a;
      printf "MEM=%d,%d\n", int(t/1024), int(used/1024);
    }}
  ' /proc/meminfo
else
  echo "MEM=0,0"
fi
TARGET_DF={q_root}
[ -d "$TARGET_DF" ] || TARGET_DF=/
df -Pk "$TARGET_DF" | awk 'NR==2 {{printf "DISK=%s,%d,%d,%d\n", $6, $2, $3, $4}}'
if command -v ss >/dev/null 2>&1; then
  echo "PORTS=$(ss -ltn 2>/dev/null | awk 'NR>1' | wc -l | tr -d ' ')"
elif command -v netstat >/dev/null 2>&1; then
  echo "PORTS=$(netstat -ltn 2>/dev/null | awk 'NR>2' | wc -l | tr -d ' ')"
else
  echo "PORTS=0"
fi
"#
    );

    let out = match runner.run_script(&script, false, None, None).await {
        Ok(o) => o,
        Err(e) => {
            res.error = Some(e.to_string());
            return res;
        }
    };
    if out.exit_code != 0 {
        res.error = Some(format!("{} {}", out.stderr.trim(), out.stdout.trim()).trim().into());
        return res;
    }

    res.online = true;
    for line in out.stdout.lines() {
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let val = v.trim();
        match k.trim() {
            "HOSTNAME" => res.hostname = val.to_string(),
            "UPTIME" => res.uptime = val.to_string(),
            "CORES" => res.cpu_cores = val.parse().unwrap_or(1),
            "CPU" => res.cpu_percent = val.parse().unwrap_or(0.0),
            "LOAD" => {
                let parts: Vec<&str> = val.split(',').collect();
                if parts.len() == 3 {
                    res.load_1 = parts[0].parse().unwrap_or(0.0);
                    res.load_5 = parts[1].parse().unwrap_or(0.0);
                    res.load_15 = parts[2].parse().unwrap_or(0.0);
                }
            }
            "MEM" => {
                let parts: Vec<&str> = val.split(',').collect();
                if parts.len() == 2 {
                    res.mem_total_mb = parts[0].parse().unwrap_or(0);
                    res.mem_used_mb = parts[1].parse().unwrap_or(0);
                    if res.mem_total_mb > 0 {
                        res.mem_percent =
                            (res.mem_used_mb as f64) * 100.0 / (res.mem_total_mb as f64);
                    }
                }
            }
            "DISK" => {
                let parts: Vec<&str> = val.split(',').collect();
                if parts.len() == 4 {
                    res.disk_mount = parts[0].to_string();
                    let tot_k: f64 = parts[1].parse().unwrap_or(0.0);
                    let used_k: f64 = parts[2].parse().unwrap_or(0.0);
                    let avail_k: f64 = parts[3].parse().unwrap_or(0.0);
                    res.disk_total_gb = tot_k / (1024.0 * 1024.0);
                    res.disk_used_gb = used_k / (1024.0 * 1024.0);
                    res.disk_avail_gb = avail_k / (1024.0 * 1024.0);
                    if tot_k > 0.0 {
                        res.disk_percent = used_k * 100.0 / tot_k;
                    }
                }
            }
            "PORTS" => res.listening_ports = val.parse().unwrap_or(0),
            "OS_NAME" => res.os_name = val.to_string(),
            "IP_ADDR" => res.ip_addr = val.to_string(),
            "NET" => {
                let parts: Vec<&str> = val.split(',').collect();
                if parts.len() == 2 {
                    res.net_rx_kbps = parts[0].parse().unwrap_or(0.0);
                    res.net_tx_kbps = parts[1].parse().unwrap_or(0.0);
                }
            }
            _ => {}
        }
    }
    if res.ip_addr.is_empty() {
        res.ip_addr = runner.server().host.clone();
    }
    res
}
