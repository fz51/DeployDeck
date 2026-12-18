use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

use crate::error::{CoreError, CoreResult};
use crate::ssh::{shell_escape, SshRunner};

/// 归一化远端 POSIX 路径：去首尾空白、合并重复斜杠、去除末尾斜杠（根目录 `/` 除外）
pub fn normalize_remote_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(trimmed.len());
    let mut prev_slash = false;
    for ch in trimmed.chars() {
        if ch == '/' {
            if !prev_slash {
                out.push('/');
                prev_slash = true;
            }
        } else {
            out.push(ch);
            prev_slash = false;
        }
    }
    if out.len() > 1 && out.ends_with('/') {
        out.pop();
    }
    out
}

/// 拼接远端 POSIX 目录与子项名称
pub fn join_remote_path(dir: &str, name: &str) -> String {
    let clean_dir = normalize_remote_path(dir);
    let clean_name = name.trim().trim_start_matches('/');
    if clean_dir.is_empty() {
        clean_name.to_string()
    } else if clean_dir == "/" {
        format!("/{clean_name}")
    } else {
        format!("{clean_dir}/{clean_name}")
    }
}

/// 校验单个文件或文件夹名（不含路径分隔符、非 `.` / `..`、无 NUL）
pub fn validate_single_name(raw: &str, label: &str) -> CoreResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::BadRequest(format!("{label}不能为空")));
    }
    if trimmed == "." || trimmed == ".." || trimmed.contains('/') || trimmed.contains('\0') {
        return Err(CoreError::BadRequest(format!(
            "非法{label}: {raw:?}（不能包含路径分隔符或相对路径）"
        )));
    }
    Ok(trimmed.to_string())
}

/// 将远端路径拆分为 `(parent_dir, base_name)`；拒绝空路径与根目录 `/`
pub fn split_remote_parent_and_name(raw_path: &str) -> CoreResult<(String, String)> {
    let clean = normalize_remote_path(raw_path);
    if clean.is_empty() || clean == "/" {
        return Err(CoreError::BadRequest("远端路径不能为空或为根目录".into()));
    }
    let (parent, name) = match clean.rsplit_once('/') {
        Some(("", base)) => ("/".to_string(), base.to_string()),
        Some((p, base)) => (p.to_string(), base.to_string()),
        None => (".".to_string(), clean),
    };
    let valid_name = validate_single_name(&name, "文件名")?;
    Ok((parent, valid_name))
}

/// 防止以 `-` 开头的成员名被 `tar` / `zip` 误解析为命令行参数（兼容 GNU / BSD / BusyBox）
pub fn tar_safe_arg(name: &str) -> String {
    if name.starts_with('-') {
        format!("./{name}")
    } else {
        name.to_string()
    }
}

/// 判断 `target_dir` 是否与 `src_dir` 相同或位于其子目录内
pub fn is_same_or_descendant(src_dir: &str, target_dir: &str) -> bool {
    let src = normalize_remote_path(src_dir);
    let dst = normalize_remote_path(target_dir);
    if src.is_empty() || dst.is_empty() {
        return false;
    }
    if src == "/" {
        return dst.starts_with('/');
    }
    dst == src || dst.starts_with(&format!("{src}/"))
}

/// 将文件/文件夹名称拆分为 `(stem, ext)`，用于生成 `name-copy` / `name-copy-2`
pub fn split_name_for_copy(name: &str, is_dir: bool) -> (String, String) {
    if is_dir {
        return (name.to_string(), String::new());
    }
    let lower = name.to_lowercase();
    for compound in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] {
        if lower.ends_with(compound) && name.len() > compound.len() {
            let split_at = name.len() - compound.len();
            let stem = &name[..split_at];
            if !stem.is_empty() && stem != "." {
                return (stem.to_string(), name[split_at..].to_string());
            }
        }
    }
    if let Some(idx) = name.rfind('.') {
        if idx > 0 {
            return (name[..idx].to_string(), name[idx..].to_string());
        }
    }
    (name.to_string(), String::new())
}

/// 生成同目录粘贴时的自动去重名称（`attempt <= 1` -> `name-copy`，`>= 2` -> `name-copy-2`）
pub fn make_copy_name(name: &str, is_dir: bool, attempt: usize) -> String {
    let (stem, ext) = split_name_for_copy(name, is_dir);
    if attempt <= 1 {
        format!("{stem}-copy{ext}")
    } else {
        format!("{stem}-copy-{attempt}{ext}")
    }
}

// ---------- Request / Plan Models ----------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SftpCopyItem {
    pub path: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub is_dir: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SftpCopyFromReq {
    pub source_server_id: String,
    /// 旧版单文件字段（保持完全向后兼容）
    #[serde(default)]
    pub source_path: Option<String>,
    #[serde(default)]
    pub target_path: Option<String>,
    /// 新版批量递归字段
    #[serde(default)]
    pub target_dir: Option<String>,
    #[serde(default)]
    pub items: Option<Vec<SftpCopyItem>>,
    /// true 表示剪切（目标成功后再删除源路径）
    #[serde(default)]
    pub cut: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyTransferItem {
    pub source_path: String,
    pub target_path: String,
    pub target_dir: String,
    pub name: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyPlan {
    pub source_server_id: String,
    pub items: Vec<CopyTransferItem>,
    pub cut: bool,
    pub legacy_single: Option<(String, String)>,
    pub batch_target_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CopyResult {
    pub copied: usize,
    pub bytes: u64,
    pub cut: bool,
}

impl SftpCopyFromReq {
    pub fn into_plan(self, target_server_id: &str) -> CoreResult<CopyPlan> {
        let source_server_id = self.source_server_id.trim().to_string();
        if source_server_id.is_empty() {
            return Err(CoreError::BadRequest("source_server_id 不能为空".into()));
        }
        let same_server = source_server_id == target_server_id;

        if let Some(raw_items) = self.items {
            let target_dir = normalize_remote_path(self.target_dir.as_deref().unwrap_or(""));
            if target_dir.is_empty() {
                return Err(CoreError::BadRequest(
                    "批量复制/剪切必须提供非空 target_dir".into(),
                ));
            }
            if raw_items.is_empty() {
                return Err(CoreError::BadRequest("复制/剪切项目列表不能为空".into()));
            }
            let mut items = Vec::with_capacity(raw_items.len());
            for raw in raw_items {
                let src = normalize_remote_path(&raw.path);
                let (_, fallback_name) = split_remote_parent_and_name(&src)?;
                let name = if raw.name.trim().is_empty() {
                    fallback_name
                } else {
                    validate_single_name(&raw.name, "条目名称")?
                };
                if same_server && raw.is_dir && is_same_or_descendant(&src, &target_dir) {
                    return Err(CoreError::BadRequest(format!(
                        "不能将目录 {src} 复制或移动到其自身或其子目录 {target_dir} 中"
                    )));
                }
                let target_path = join_remote_path(&target_dir, &name);
                items.push(CopyTransferItem {
                    source_path: src,
                    target_path,
                    target_dir: target_dir.clone(),
                    name,
                    is_dir: raw.is_dir,
                });
            }
            return Ok(CopyPlan {
                source_server_id,
                items,
                cut: self.cut,
                legacy_single: None,
                batch_target_dir: Some(target_dir),
            });
        }

        // Backward-compatible single-item payload: { source_server_id, source_path, target_path, cut? }
        let src = normalize_remote_path(self.source_path.as_deref().unwrap_or(""));
        let dst = normalize_remote_path(self.target_path.as_deref().unwrap_or(""));
        if src.is_empty() || dst.is_empty() {
            return Err(CoreError::BadRequest(
                "请提供 source_path + target_path，或提供 target_dir + items".into(),
            ));
        }
        let _ = split_remote_parent_and_name(&src)?;
        let (target_dir, name) = split_remote_parent_and_name(&dst)?;
        Ok(CopyPlan {
            source_server_id,
            items: vec![CopyTransferItem {
                source_path: src.clone(),
                target_path: dst.clone(),
                target_dir,
                name,
                is_dir: false,
            }],
            cut: self.cut,
            legacy_single: Some((src, dst)),
            batch_target_dir: None,
        })
    }
}

// ---------- Same-Server Copy/Cut Shell Builder ----------

/// 构造同主机快速批量 `cp -a` / `mv` 脚本（严格 POSIX 单引号转义、自动处理 `src == dst` 冲突并统计字节数）
pub fn build_same_server_copy_script(items: &[CopyTransferItem], cut: bool) -> CoreResult<String> {
    if items.is_empty() {
        return Err(CoreError::BadRequest("复制/剪切项目列表不能为空".into()));
    }

    let mut script = String::from(
        "set -e\n\
         total_bytes=0\n\
         add_bytes() {\n\
           local p=\"$1\"\n\
           local b=\"\"\n\
           if [ -L \"$p\" ]; then\n\
             b=0\n\
           elif b=$(du -sb -- \"$p\" 2>/dev/null | awk '{print $1}') && [ -n \"$b\" ]; then\n\
             :\n\
           elif [ -f \"$p\" ] && b=$(stat -c%s -- \"$p\" 2>/dev/null) && [ -n \"$b\" ]; then\n\
             :\n\
           elif [ -f \"$p\" ] && b=$(stat -f%z -- \"$p\" 2>/dev/null) && [ -n \"$b\" ]; then\n\
             :\n\
           elif b=$(du -sk -- \"$p\" 2>/dev/null | awk '{print $1 * 1024}') && [ -n \"$b\" ]; then\n\
             :\n\
           else\n\
             b=0\n\
           fi\n\
           total_bytes=$((total_bytes + b))\n\
         }\n",
    );

    // 预检阶段：在修改任何文件前验证目录写权限与源路径存在，确保 sudo 回退不会留下半成品副本
    let mut seen_target_dirs = HashSet::new();
    for item in items {
        if seen_target_dirs.insert(item.target_dir.clone()) {
            let td = shell_escape(&item.target_dir);
            script.push_str(&format!("mkdir -p -- {td}\n"));
            script.push_str(&format!("test -w {td}\n"));
        }
    }

    for item in items {
        if cut && item.source_path == item.target_path {
            continue;
        }
        let src = shell_escape(&item.source_path);
        script.push_str(&format!("if [ ! -e {src} ] && [ ! -L {src} ]; then echo '源路径不存在' >&2; exit 1; fi\n"));
        if cut {
            let (src_parent, _) = split_remote_parent_and_name(&item.source_path)?;
            script.push_str(&format!("test -w {}\n", shell_escape(&src_parent)));
        }
    }

    // 执行阶段
    for item in items {
        let src_q = shell_escape(&item.source_path);
        let dst_q = shell_escape(&item.target_path);

        if cut {
            if item.source_path == item.target_path {
                // 剪切到原位：安全空操作，避免 `mv a a` 报错或误删
                script.push_str(&format!("add_bytes {src_q}\n"));
                continue;
            }
            script.push_str(&format!(
                "if [ -d {dst_q} ]; then echo '目标位置已存在同名目录' >&2; exit 1; fi\n\
                 mv -f -- {src_q} {dst_q}\n\
                 add_bytes {dst_q}\n"
            ));
        } else {
            let (stem, ext) = split_name_for_copy(&item.name, item.is_dir);
            let first_copy_name = make_copy_name(&item.name, item.is_dir, 1);
            let first_copy_path = join_remote_path(&item.target_dir, &first_copy_name);
            let numbered_prefix = join_remote_path(&item.target_dir, &format!("{stem}-copy-"));
            let first_copy_q = shell_escape(&first_copy_path);
            let prefix_q = shell_escape(&numbered_prefix);
            let ext_q = shell_escape(&ext);

            if item.source_path == item.target_path {
                // 同目录粘贴：自动重命名为 name-copy / name-copy-2 ...
                script.push_str(&format!(
                    "dst={first_copy_q}\n\
                     if [ -e \"$dst\" ] || [ -L \"$dst\" ]; then\n\
                       i=2\n\
                       while [ -e {prefix_q}\"$i\"{ext_q} ] || [ -L {prefix_q}\"$i\"{ext_q} ]; do\n\
                         i=$((i + 1))\n\
                       done\n\
                       dst={prefix_q}\"$i\"{ext_q}\n\
                     fi\n\
                     cp -a -- {src_q} \"$dst\"\n\
                     add_bytes \"$dst\"\n"
                ));
            } else {
                // 异目录粘贴：若源与目标均是已存在目录，同样自动生成 -copy 避免嵌套进 dst/name
                script.push_str(&format!(
                    "dst={dst_q}\n\
                     if [ -d {src_q} ] && [ -d \"$dst\" ]; then\n\
                       dst={first_copy_q}\n\
                       if [ -e \"$dst\" ] || [ -L \"$dst\" ]; then\n\
                         i=2\n\
                         while [ -e {prefix_q}\"$i\"{ext_q} ] || [ -L {prefix_q}\"$i\"{ext_q} ]; do\n\
                           i=$((i + 1))\n\
                         done\n\
                         dst={prefix_q}\"$i\"{ext_q}\n\
                       fi\n\
                     fi\n\
                     cp -a -- {src_q} \"$dst\"\n\
                     add_bytes \"$dst\"\n"
                ));
            }
        }
    }

    script.push_str("printf '__DD_BYTES__=%s\\n' \"$total_bytes\"\n");
    Ok(script)
}

/// 从同主机复制脚本 stdout 中提取 `__DD_BYTES__=<n>` 字节总数
pub fn parse_bytes_marker(stdout: &str) -> u64 {
    for line in stdout.lines().rev() {
        if let Some(rest) = line.trim().strip_prefix("__DD_BYTES__=") {
            if let Ok(n) = rest.trim().parse::<u64>() {
                return n;
            }
        }
    }
    0
}

// ---------- Local Directory Packing (.tar.gz) ----------

/// 将本地目录（含其自身目录名）递归打包为 `.tar.gz` 归档文件，返回 `(folder_name, archive_bytes)`
pub fn pack_local_dir_to_tar_gz(local_dir: &Path, out_archive: &Path) -> CoreResult<(String, u64)> {
    if !local_dir.exists() {
        return Err(CoreError::NotFound(format!(
            "本地目录不存在: {}",
            local_dir.display()
        )));
    }
    if !local_dir.is_dir() {
        return Err(CoreError::BadRequest(format!(
            "目标路径不是目录: {}",
            local_dir.display()
        )));
    }
    let canon_dir = fs::canonicalize(local_dir).unwrap_or_else(|_| local_dir.to_path_buf());
    let folder_name = canon_dir
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .ok_or_else(|| CoreError::BadRequest("无法上传根目录或无效目录名".into()))?
        .to_string();

    if let Some(parent) = out_archive.parent() {
        fs::create_dir_all(parent)?;
    }

    {
        let out_file = File::create(out_archive)?;
        let encoder = GzEncoder::new(out_file, Compression::default());
        let mut builder = tar::Builder::new(encoder);
        builder.follow_symlinks(false);

        for entry in WalkDir::new(&canon_dir).follow_links(false) {
            let entry = entry.map_err(|e| CoreError::Io(io::Error::other(e.to_string())))?;
            let path = entry.path();
            let rel = path
                .strip_prefix(&canon_dir)
                .map_err(|e| CoreError::Internal(e.to_string()))?;
            let arc_path = if rel.as_os_str().is_empty() {
                PathBuf::from(&folder_name)
            } else {
                Path::new(&folder_name).join(rel)
            };

            let ft = entry.file_type();
            if ft.is_symlink() {
                let target = fs::read_link(path)?;
                let mut header = tar::Header::new_gnu();
                header.set_entry_type(tar::EntryType::Symlink);
                header.set_size(0);
                header.set_mode(0o777);
                if let Ok(meta) = fs::symlink_metadata(path) {
                    if let Ok(mtime) = meta.modified() {
                        if let Ok(dur) = mtime.duration_since(std::time::UNIX_EPOCH) {
                            header.set_mtime(dur.as_secs());
                        }
                    }
                }
                builder.append_link(&mut header, &arc_path, &target)?;
            } else if ft.is_dir() {
                builder.append_dir(&arc_path, path)?;
            } else if ft.is_file() {
                builder.append_path_with_name(path, &arc_path)?;
            }
        }

        let encoder = builder.into_inner()?;
        encoder.finish()?;
    }

    let bytes = fs::metadata(out_archive)?.len();
    Ok((folder_name, bytes))
}

// ---------- Remote Archive / Compress / Extract Builders ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompressFormat {
    TarGz,
    Zip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtractKind {
    TarGz,
    TarXz,
    TarBz2,
    Tar,
    Zip,
}

pub fn resolve_compress_format(
    format: Option<&str>,
    archive_name: &str,
) -> CoreResult<CompressFormat> {
    match format.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => match raw.to_lowercase().as_str() {
            "tar.gz" | "tgz" => Ok(CompressFormat::TarGz),
            "zip" => Ok(CompressFormat::Zip),
            other => Err(CoreError::BadRequest(format!(
                "不支持的压缩格式: {other}（支持 tar.gz 或 zip）"
            ))),
        },
        None => {
            if archive_name.to_lowercase().ends_with(".zip") {
                Ok(CompressFormat::Zip)
            } else {
                Ok(CompressFormat::TarGz)
            }
        }
    }
}

pub fn detect_extract_kind(archive_path: &str) -> Option<ExtractKind> {
    let lower = archive_path.trim().to_lowercase();
    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        Some(ExtractKind::TarGz)
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        Some(ExtractKind::TarXz)
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") || lower.ends_with(".tbz") {
        Some(ExtractKind::TarBz2)
    } else if lower.ends_with(".tar") {
        Some(ExtractKind::Tar)
    } else if lower.ends_with(".zip") {
        Some(ExtractKind::Zip)
    } else {
        None
    }
}

/// 构造远端目录/文件压缩命令，返回 `(shell_script, archive_path, format)`
pub fn build_compress_command(
    base_dir: &str,
    names: &[String],
    archive_name: &str,
    format: Option<&str>,
) -> CoreResult<(String, String, CompressFormat)> {
    let clean_base = normalize_remote_path(base_dir);
    if clean_base.is_empty() {
        return Err(CoreError::BadRequest("base_dir 不能为空".into()));
    }
    if names.is_empty() {
        return Err(CoreError::BadRequest("待压缩列表 names 不能为空".into()));
    }
    let clean_archive = validate_single_name(archive_name, "归档文件名")?;
    let fmt = resolve_compress_format(format, &clean_archive)?;

    let mut escaped_names = Vec::with_capacity(names.len());
    for raw in names {
        let valid = validate_single_name(raw, "待压缩条目名称")?;
        escaped_names.push(shell_escape(&tar_safe_arg(&valid)));
    }

    let archive_arg = shell_escape(&tar_safe_arg(&clean_archive));
    let base_arg = shell_escape(&clean_base);
    let members = escaped_names.join(" ");

    let cmd = match fmt {
        CompressFormat::TarGz => {
            format!("cd {base_arg} && tar -czf {archive_arg} {members}")
        }
        CompressFormat::Zip => {
            format!("cd {base_arg} && zip -r {archive_arg} {members}")
        }
    };
    let archive_path = join_remote_path(&clean_base, &clean_archive);
    Ok((cmd, archive_path, fmt))
}

/// 构造远端归档自动识别解压命令，返回 `(shell_script, resolved_target_dir)`
pub fn build_extract_command(
    archive_path: &str,
    target_dir: Option<&str>,
) -> CoreResult<(String, String)> {
    let clean_archive = normalize_remote_path(archive_path);
    let (parent_dir, _) = split_remote_parent_and_name(&clean_archive)?;
    let kind = detect_extract_kind(&clean_archive).ok_or_else(|| {
        CoreError::BadRequest(format!(
            "不支持的归档格式: {clean_archive}（支持 .tar.gz / .tgz / .tar.xz / .tar.bz2 / .tar / .zip）"
        ))
    })?;

    let resolved_target = match target_dir.map(normalize_remote_path).filter(|s| !s.is_empty()) {
        Some(dir) => dir,
        None => parent_dir,
    };

    let arc_q = shell_escape(&clean_archive);
    let dst_q = shell_escape(&resolved_target);

    let cmd = match kind {
        ExtractKind::TarGz => format!("mkdir -p -- {dst_q} && tar -xzf {arc_q} -C {dst_q}"),
        ExtractKind::TarXz => format!("mkdir -p -- {dst_q} && tar -xJf {arc_q} -C {dst_q}"),
        ExtractKind::TarBz2 => format!("mkdir -p -- {dst_q} && tar -xjf {arc_q} -C {dst_q}"),
        ExtractKind::Tar => format!("mkdir -p -- {dst_q} && tar -xf {arc_q} -C {dst_q}"),
        ExtractKind::Zip => format!(
            "mkdir -p -- {dst_q} && (if command -v unzip >/dev/null 2>&1; then unzip -o {arc_q} -d {dst_q}; elif command -v python3 >/dev/null 2>&1; then python3 -m zipfile -e {arc_q} {dst_q}; else echo 'unzip command not found' >&2; exit 127; fi)"
        ),
    };
    Ok((cmd, resolved_target))
}

pub fn build_upload_dir_extract_command(remote_tmp_archive: &str, remote_dir: &str) -> String {
    let tmp_q = shell_escape(remote_tmp_archive);
    let dir_q = shell_escape(remote_dir);
    format!("mkdir -p -- {dir_q} && tar -xzf {tmp_q} -C {dir_q} && rm -f -- {tmp_q}")
}

pub fn build_download_dir_tar_command(
    remote_path: &str,
    remote_tmp_archive: &str,
) -> CoreResult<String> {
    let (parent, base_name) = split_remote_parent_and_name(remote_path)?;
    let tmp_q = shell_escape(remote_tmp_archive);
    let parent_q = shell_escape(&parent);
    let base_q = shell_escape(&tar_safe_arg(&base_name));
    Ok(format!(
        "tar -czf {tmp_q} -C {parent_q} {base_q} && chmod 0644 -- {tmp_q}"
    ))
}

pub fn build_cross_server_dir_tar_stream_command(source_path: &str) -> CoreResult<String> {
    let (parent, base_name) = split_remote_parent_and_name(source_path)?;
    let parent_q = shell_escape(&parent);
    let base_q = shell_escape(&tar_safe_arg(&base_name));
    Ok(format!("tar -czf - -C {parent_q} {base_q}"))
}

// ---------- High-Level Async Execution ----------

#[derive(Debug, Clone, Serialize)]
pub struct UploadDirResult {
    pub remote_dir: String,
    pub folder_name: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadDirResult {
    pub local_path: String,
    pub bytes: u64,
}

/// 执行同主机或跨主机 Copy / Cut / Paste（支持单文件、多选与递归目录）
pub async fn execute_copy_from(
    src_runner: &SshRunner,
    dst_runner: &SshRunner,
    target_server_id: &str,
    plan: &CopyPlan,
) -> CoreResult<CopyResult> {
    // 1. 同主机快速路径：直接远端 shell `cp -a` / `mv`
    if plan.source_server_id == target_server_id {
        let script = build_same_server_copy_script(&plan.items, plan.cut)?;
        let out = dst_runner.run_script_with_sudo_fallback(&script).await?;
        if out.exit_code != 0 {
            let detail = if !out.stderr.trim().is_empty() {
                out.stderr.trim()
            } else {
                out.stdout.trim()
            };
            let verb = if plan.cut { "移动" } else { "复制" };
            return Err(CoreError::Ssh(format!("同主机{verb}失败: {detail}")));
        }
        let bytes = parse_bytes_marker(&out.stdout);
        return Ok(CopyResult {
            copied: plan.items.len(),
            bytes,
            cut: plan.cut,
        });
    }

    // 2. 跨主机路径：先将所有条目可靠落盘/解压到目标主机，全部成功后再在 cut 模式下删除源路径
    let mut total_bytes: u64 = 0;

    for item in &plan.items {
        if item.is_dir {
            let uuid = uuid::Uuid::new_v4().simple().to_string();
            let local_tmp = std::env::temp_dir().join(format!(".dd-xfer-{uuid}.tar.gz"));
            let remote_tmp = format!("/tmp/.dd-xfer-{uuid}.tar.gz");

            let tar_cmd = build_cross_server_dir_tar_stream_command(&item.source_path)?;
            let (code, archive_bytes, stderr) = src_runner
                .run_script_stdout_to_file_with_sudo_fallback(&tar_cmd, &local_tmp)
                .await?;
            if code != 0 {
                let _ = tokio::fs::remove_file(&local_tmp).await;
                return Err(CoreError::Ssh(format!(
                    "源主机打包目录失败 ({}): {}",
                    item.source_path,
                    stderr.trim()
                )));
            }

            let upload_res = dst_runner
                .sftp_upload_direct_file(&local_tmp, &remote_tmp)
                .await;
            let _ = tokio::fs::remove_file(&local_tmp).await;
            upload_res?;

            let (_, src_base) = split_remote_parent_and_name(&item.source_path)?;
            let extract_script = if src_base == item.name {
                build_upload_dir_extract_command(&remote_tmp, &item.target_dir)
            } else {
                let stage_dir = format!("/tmp/.dd-xext-{uuid}");
                let extracted_src = join_remote_path(&stage_dir, &src_base);
                format!(
                    "set -e\n\
                     mkdir -p -- {} {}\n\
                     tar -xzf {} -C {}\n\
                     mv -f -- {} {}\n\
                     rm -rf -- {} {}",
                    shell_escape(&stage_dir),
                    shell_escape(&item.target_dir),
                    shell_escape(&remote_tmp),
                    shell_escape(&stage_dir),
                    shell_escape(&extracted_src),
                    shell_escape(&item.target_path),
                    shell_escape(&stage_dir),
                    shell_escape(&remote_tmp),
                )
            };

            let ext_out = dst_runner
                .run_script_with_sudo_fallback(&extract_script)
                .await;
            match ext_out {
                Ok(out) if out.exit_code == 0 => {
                    total_bytes += archive_bytes;
                }
                Ok(out) => {
                    let _ = dst_runner
                        .run_script_with_sudo_fallback(&format!(
                            "rm -f -- {}",
                            shell_escape(&remote_tmp)
                        ))
                        .await;
                    let detail = if !out.stderr.trim().is_empty() {
                        out.stderr.trim()
                    } else {
                        out.stdout.trim()
                    };
                    return Err(CoreError::Ssh(format!(
                        "目标主机解压目录失败 ({}): {detail}",
                        item.target_path
                    )));
                }
                Err(e) => {
                    let _ = dst_runner
                        .run_script_with_sudo_fallback(&format!(
                            "rm -f -- {}",
                            shell_escape(&remote_tmp)
                        ))
                        .await;
                    return Err(e);
                }
            }
        } else {
            let uuid = uuid::Uuid::new_v4().simple().to_string();
            let local_tmp = std::env::temp_dir().join(format!(".dd-xfer-{uuid}.tmp"));

            let dl_res = src_runner
                .sftp_download_file_with_mode(&item.source_path, &local_tmp)
                .await;
            let (bytes, mode) = match dl_res {
                Ok(pair) => pair,
                Err(e) => {
                    let _ = tokio::fs::remove_file(&local_tmp).await;
                    return Err(e);
                }
            };

            let up_res = dst_runner
                .upload_file(
                    &local_tmp,
                    &item.target_path,
                    mode.unwrap_or(0o644),
                    None,
                    None,
                )
                .await;
            let _ = tokio::fs::remove_file(&local_tmp).await;
            up_res?;
            total_bytes += bytes;
        }
    }

    // 仅在目标主机全部复制/解压成功后执行剪切清理，避免中途失败导致源数据丢失
    if plan.cut {
        for item in &plan.items {
            src_runner
                .sftp_remove(&item.source_path, item.is_dir)
                .await?;
        }
    }

    Ok(CopyResult {
        copied: plan.items.len(),
        bytes: total_bytes,
        cut: plan.cut,
    })
}

/// 递归打包并上传本地文件夹到远端目录
pub async fn execute_upload_dir(
    runner: &SshRunner,
    local_dir: &Path,
    remote_dir: &str,
) -> CoreResult<UploadDirResult> {
    let clean_remote_dir = normalize_remote_path(remote_dir);
    if clean_remote_dir.is_empty() {
        return Err(CoreError::BadRequest("remote_dir 不能为空".into()));
    }

    let uuid = uuid::Uuid::new_v4().simple().to_string();
    let local_tmp = std::env::temp_dir().join(format!(".dd-updir-{uuid}.tar.gz"));
    let remote_tmp = format!("/tmp/.dd-updir-{uuid}.tar.gz");

    let local_dir_owned = local_dir.to_path_buf();
    let local_tmp_pack = local_tmp.clone();
    let pack_res = tokio::task::spawn_blocking(move || {
        pack_local_dir_to_tar_gz(&local_dir_owned, &local_tmp_pack)
    })
    .await
    .map_err(|e| CoreError::Internal(format!("本地文件夹打包线程异常: {e}")))?;

    let (folder_name, bytes) = match pack_res {
        Ok(res) => res,
        Err(e) => {
            let _ = tokio::fs::remove_file(&local_tmp).await;
            return Err(e);
        }
    };

    let upload_res = runner
        .sftp_upload_direct_file(&local_tmp, &remote_tmp)
        .await;
    let _ = tokio::fs::remove_file(&local_tmp).await;
    upload_res?;

    let extract_cmd = build_upload_dir_extract_command(&remote_tmp, &clean_remote_dir);
    let out = runner.run_script_with_sudo_fallback(&extract_cmd).await;
    match out {
        Ok(res) if res.exit_code == 0 => Ok(UploadDirResult {
            remote_dir: clean_remote_dir,
            folder_name,
            bytes,
        }),
        Ok(res) => {
            let _ = runner
                .run_script_with_sudo_fallback(&format!(
                    "rm -f -- {}",
                    shell_escape(&remote_tmp)
                ))
                .await;
            let detail = if !res.stderr.trim().is_empty() {
                res.stderr.trim()
            } else {
                res.stdout.trim()
            };
            Err(CoreError::Ssh(format!(
                "远端解压上传文件夹失败 ({clean_remote_dir}): {detail}"
            )))
        }
        Err(e) => {
            let _ = runner
                .run_script_with_sudo_fallback(&format!(
                    "rm -f -- {}",
                    shell_escape(&remote_tmp)
                ))
                .await;
            Err(e)
        }
    }
}

/// 打包并下载远端文件夹到本地 `.tar.gz` 路径
pub async fn execute_download_dir(
    runner: &SshRunner,
    remote_path: &str,
    local_archive_path: &Path,
) -> CoreResult<DownloadDirResult> {
    let uuid = uuid::Uuid::new_v4().simple().to_string();
    let remote_tmp = format!("/tmp/.dd-dndir-{uuid}.tar.gz");
    let tar_cmd = build_download_dir_tar_command(remote_path, &remote_tmp)?;

    let out = runner.run_script_with_sudo_fallback(&tar_cmd).await?;
    if out.exit_code != 0 {
        let _ = runner
            .run_script_with_sudo_fallback(&format!("rm -f -- {}", shell_escape(&remote_tmp)))
            .await;
        let detail = if !out.stderr.trim().is_empty() {
            out.stderr.trim()
        } else {
            out.stdout.trim()
        };
        return Err(CoreError::Ssh(format!(
            "远端打包目录失败 ({remote_path}): {detail}"
        )));
    }

    let dl_res = runner
        .sftp_download_file(&remote_tmp, local_archive_path)
        .await;
    let _ = runner
        .run_script_with_sudo_fallback(&format!("rm -f -- {}", shell_escape(&remote_tmp)))
        .await;
    let bytes = dl_res?;

    Ok(DownloadDirResult {
        local_path: local_archive_path.to_string_lossy().to_string(),
        bytes,
    })
}

/// 在远端主机压缩选中的文件/文件夹
pub async fn execute_compress(
    runner: &SshRunner,
    base_dir: &str,
    names: &[String],
    archive_name: &str,
    format: Option<&str>,
) -> CoreResult<String> {
    let (cmd, archive_path, fmt) = build_compress_command(base_dir, names, archive_name, format)?;
    let out = runner.run_script_with_sudo_fallback(&cmd).await?;
    if out.exit_code != 0 {
        if out.exit_code == 127 && fmt == CompressFormat::Zip {
            return Err(CoreError::Ssh(
                "远端主机未安装 zip 命令，请改用 tar.gz 格式或在目标主机安装 zip".into(),
            ));
        }
        let detail = if !out.stderr.trim().is_empty() {
            out.stderr.trim()
        } else {
            out.stdout.trim()
        };
        return Err(CoreError::Ssh(format!("远端压缩失败: {detail}")));
    }
    Ok(archive_path)
}

/// 在远端主机自动识别格式并解压归档文件
pub async fn execute_extract(
    runner: &SshRunner,
    archive_path: &str,
    target_dir: Option<&str>,
) -> CoreResult<String> {
    let (cmd, resolved_dir) = build_extract_command(archive_path, target_dir)?;
    let out = runner.run_script_with_sudo_fallback(&cmd).await?;
    if out.exit_code != 0 {
        if out.exit_code == 127 {
            return Err(CoreError::Ssh(
                "远端主机缺少对应解压工具（如 unzip / xz / bzip2），请先安装后重试".into(),
            ));
        }
        let detail = if !out.stderr.trim().is_empty() {
            out.stderr.trim()
        } else {
            out.stdout.trim()
        };
        return Err(CoreError::Ssh(format!("远端解压失败: {detail}")));
    }
    Ok(resolved_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::GzDecoder;
    use std::process::Command;
    use tempfile::tempdir;

    #[test]
    fn shell_escape_handles_empty_spaces_quotes_and_injection() {
        assert_eq!(shell_escape(""), "''");
        assert_eq!(shell_escape("/var/www/app"), "'/var/www/app'");
        assert_eq!(shell_escape("/tmp/my folder/a b.txt"), "'/tmp/my folder/a b.txt'");
        assert_eq!(shell_escape("it's a 'test'"), "'it'\\''s a '\\''test'\\'''");
        assert_eq!(
            shell_escape("$(rm -rf /) `whoami` ; echo $HOME"),
            "'$(rm -rf /) `whoami` ; echo $HOME'"
        );
        assert_eq!(shell_escape("中文 目录/配置.yml"), "'中文 目录/配置.yml'");
    }

    #[test]
    fn remote_path_helpers_normalize_join_split_and_guard_descendants() {
        assert_eq!(normalize_remote_path("  /opt//app/// "), "/opt/app");
        assert_eq!(normalize_remote_path("///"), "/");
        assert_eq!(normalize_remote_path("/"), "/");
        assert_eq!(normalize_remote_path(""), "");

        assert_eq!(join_remote_path("/", "etc"), "/etc");
        assert_eq!(join_remote_path("/opt/app/", "config.yml"), "/opt/app/config.yml");

        assert_eq!(
            split_remote_parent_and_name("/var/www/site/").unwrap(),
            ("/var/www".into(), "site".into())
        );
        assert_eq!(
            split_remote_parent_and_name("/etc").unwrap(),
            ("/".into(), "etc".into())
        );
        assert!(split_remote_parent_and_name("/").is_err());
        assert!(split_remote_parent_and_name("   ").is_err());

        assert!(is_same_or_descendant("/opt/app", "/opt/app"));
        assert!(is_same_or_descendant("/opt/app", "/opt/app/sub/dir"));
        assert!(!is_same_or_descendant("/opt/app", "/opt/app2"));
        assert!(!is_same_or_descendant("/opt/app", "/opt"));

        assert_eq!(tar_safe_arg("-weird"), "./-weird");
        assert_eq!(tar_safe_arg("normal.txt"), "normal.txt");
    }

    #[test]
    fn copy_name_collision_preserves_extensions_compound_and_dotfiles() {
        assert_eq!(make_copy_name("report.txt", false, 1), "report-copy.txt");
        assert_eq!(make_copy_name("report.txt", false, 2), "report-copy-2.txt");
        assert_eq!(
            make_copy_name("release.tar.gz", false, 1),
            "release-copy.tar.gz"
        );
        assert_eq!(
            make_copy_name("release.tar.gz", false, 3),
            "release-copy-3.tar.gz"
        );
        assert_eq!(make_copy_name(".env", false, 1), ".env-copy");
        assert_eq!(make_copy_name("Makefile", false, 1), "Makefile-copy");
        assert_eq!(make_copy_name("v1.0.dist", true, 1), "v1.0.dist-copy");
    }

    #[test]
    fn copy_from_request_parses_legacy_and_batch_modes() {
        // Legacy single-file payload
        let legacy: SftpCopyFromReq = serde_json::from_str(
            r#"{
                "source_server_id": "srv-a",
                "source_path": "/etc/nginx/nginx.conf",
                "target_path": "/tmp/nginx.conf"
            }"#,
        )
        .unwrap();
        let plan = legacy.into_plan("srv-b").unwrap();
        assert_eq!(plan.source_server_id, "srv-a");
        assert!(!plan.cut);
        assert_eq!(
            plan.legacy_single,
            Some(("/etc/nginx/nginx.conf".into(), "/tmp/nginx.conf".into()))
        );
        assert_eq!(plan.items.len(), 1);
        assert_eq!(plan.items[0].target_dir, "/tmp");
        assert_eq!(plan.items[0].name, "nginx.conf");
        assert!(!plan.items[0].is_dir);

        // Batch recursive cut payload
        let batch: SftpCopyFromReq = serde_json::from_str(
            r#"{
                "source_server_id": "srv-a",
                "target_dir": "/opt/deploy/",
                "items": [
                    { "path": "/var/www/site", "name": "site", "is_dir": true },
                    { "path": "/var/www/app config.yml", "name": "", "is_dir": false }
                ],
                "cut": true
            }"#,
        )
        .unwrap();
        let plan2 = batch.into_plan("srv-b").unwrap();
        assert!(plan2.cut);
        assert_eq!(plan2.batch_target_dir.as_deref(), Some("/opt/deploy"));
        assert_eq!(plan2.items.len(), 2);
        assert_eq!(plan2.items[0].target_path, "/opt/deploy/site");
        assert!(plan2.items[0].is_dir);
        assert_eq!(plan2.items[1].name, "app config.yml");
        assert_eq!(plan2.items[1].target_path, "/opt/deploy/app config.yml");

        // Reject copying a directory into itself on same server
        let self_copy: SftpCopyFromReq = serde_json::from_str(
            r#"{
                "source_server_id": "srv-a",
                "target_dir": "/opt/app/nested",
                "items": [{ "path": "/opt/app", "name": "app", "is_dir": true }]
            }"#,
        )
        .unwrap();
        assert!(matches!(
            self_copy.into_plan("srv-a"),
            Err(CoreError::BadRequest(_))
        ));

        // Reject empty items array
        let empty_batch: SftpCopyFromReq = serde_json::from_str(
            r#"{
                "source_server_id": "srv-a",
                "target_dir": "/opt/app",
                "items": []
            }"#,
        )
        .unwrap();
        assert!(matches!(
            empty_batch.into_plan("srv-a"),
            Err(CoreError::BadRequest(_))
        ));
    }

    #[test]
    fn compress_and_extract_command_builders_escape_and_detect_formats() {
        let (cmd, arc_path, fmt) = build_compress_command(
            "/var/my's dir",
            &["sub folder".into(), "-dash.txt".into()],
            "out archive.tar.gz",
            None,
        )
        .unwrap();
        assert_eq!(fmt, CompressFormat::TarGz);
        assert_eq!(arc_path, "/var/my's dir/out archive.tar.gz");
        assert!(cmd.contains("cd '/var/my'\\''s dir'"));
        assert!(cmd.contains("tar -czf 'out archive.tar.gz' 'sub folder' './-dash.txt'"));

        let (zip_cmd, zip_path, zip_fmt) = build_compress_command(
            "/opt/app",
            &["dist".into()],
            "bundle.zip",
            Some("zip"),
        )
        .unwrap();
        assert_eq!(zip_fmt, CompressFormat::Zip);
        assert_eq!(zip_path, "/opt/app/bundle.zip");
        assert_eq!(zip_cmd, "cd '/opt/app' && zip -r 'bundle.zip' 'dist'");

        // Reject path traversal in names
        assert!(build_compress_command("/opt/app", &["../secret".into()], "a.tar.gz", None).is_err());
        assert!(build_compress_command("/opt/app", &["ok".into()], "sub/a.tar.gz", None).is_err());
        assert!(build_compress_command("/opt/app", &["ok".into()], "a.rar", Some("rar")).is_err());

        // Auto-detect extract formats & default parent dir
        let (ext_gz, dir_gz) = build_extract_command("/opt/my dir/pkg.tgz", None).unwrap();
        assert_eq!(dir_gz, "/opt/my dir");
        assert!(ext_gz.contains("tar -xzf '/opt/my dir/pkg.tgz' -C '/opt/my dir'"));

        let (ext_xz, _) = build_extract_command("/tmp/a.tar.xz", Some("/opt/out")).unwrap();
        assert!(ext_xz.contains("tar -xJf '/tmp/a.tar.xz' -C '/opt/out'"));

        let (ext_bz2, _) = build_extract_command("/tmp/a.tar.bz2", None).unwrap();
        assert!(ext_bz2.contains("tar -xjf '/tmp/a.tar.bz2' -C '/tmp'"));

        let (ext_tar, _) = build_extract_command("/tmp/a.tar", None).unwrap();
        assert!(ext_tar.contains("tar -xf '/tmp/a.tar' -C '/tmp'"));

        let (ext_zip, dir_zip) = build_extract_command("/tmp/my pack.zip", Some("/tmp/out")).unwrap();
        assert_eq!(dir_zip, "/tmp/out");
        assert!(ext_zip.contains("unzip -o '/tmp/my pack.zip' -d '/tmp/out'"));

        assert!(build_extract_command("/tmp/unknown.7z", None).is_err());
    }

    #[test]
    fn pack_local_dir_to_tar_gz_preserves_root_folder_nested_empty_and_special_names() {
        let root = tempdir().unwrap();
        let src_dir = root.path().join("my folder's");
        fs::create_dir_all(src_dir.join("nested/sub dir")).unwrap();
        fs::create_dir_all(src_dir.join("empty_folder")).unwrap();
        fs::write(src_dir.join("hello world.txt"), b"deploydeck-sftp-content").unwrap();
        fs::write(src_dir.join("nested/sub dir/app.conf"), b"port=8080\n").unwrap();

        let archive_path = root.path().join("upload.tar.gz");
        let (folder_name, bytes) = pack_local_dir_to_tar_gz(&src_dir, &archive_path).unwrap();
        assert_eq!(folder_name, "my folder's");
        assert!(bytes > 0);

        // Extract using tar crate and verify full tree including basename folder
        let extract_dir = root.path().join("extracted");
        fs::create_dir_all(&extract_dir).unwrap();
        let f = File::open(&archive_path).unwrap();
        let mut archive = tar::Archive::new(GzDecoder::new(f));
        archive.unpack(&extract_dir).unwrap();

        assert_eq!(
            fs::read_to_string(extract_dir.join("my folder's/hello world.txt")).unwrap(),
            "deploydeck-sftp-content"
        );
        assert_eq!(
            fs::read_to_string(extract_dir.join("my folder's/nested/sub dir/app.conf")).unwrap(),
            "port=8080\n"
        );
        assert!(extract_dir.join("my folder's/empty_folder").is_dir());
    }

    #[test]
    fn same_server_copy_and_cut_script_executes_cleanly_in_real_bash() {
        let dir = tempdir().unwrap();
        let base = dir.path().to_string_lossy().to_string();
        let file_a = dir.path().join("it's a file.txt");
        let folder_b = dir.path().join("nested dir");
        fs::write(&file_a, b"hello world 12345").unwrap();
        fs::create_dir_all(folder_b.join("inner")).unwrap();
        fs::write(folder_b.join("inner/data.bin"), b"abcdef").unwrap();

        // 1. Same-dir copy -> auto-generates -copy
        let req1: SftpCopyFromReq = serde_json::from_value(serde_json::json!({
            "source_server_id": "srv-1",
            "target_dir": base,
            "items": [
                { "path": file_a.to_string_lossy(), "name": "it's a file.txt", "is_dir": false },
                { "path": folder_b.to_string_lossy(), "name": "nested dir", "is_dir": true }
            ],
            "cut": false
        }))
        .unwrap();
        let plan1 = req1.into_plan("srv-1").unwrap();
        let script1 = build_same_server_copy_script(&plan1.items, plan1.cut).unwrap();
        let out1 = Command::new("bash").arg("-c").arg(&script1).output().unwrap();
        assert!(
            out1.status.success(),
            "script1 failed: {}",
            String::from_utf8_lossy(&out1.stderr)
        );
        let bytes1 = parse_bytes_marker(&String::from_utf8_lossy(&out1.stdout));
        assert!(bytes1 >= 17);
        assert_eq!(
            fs::read_to_string(dir.path().join("it's a file-copy.txt")).unwrap(),
            "hello world 12345"
        );
        assert_eq!(
            fs::read_to_string(dir.path().join("nested dir-copy/inner/data.bin")).unwrap(),
            "abcdef"
        );

        // 2. Second same-dir copy -> auto-generates -copy-2
        let out2 = Command::new("bash").arg("-c").arg(&script1).output().unwrap();
        assert!(
            out2.status.success(),
            "script2 failed: {}",
            String::from_utf8_lossy(&out2.stderr)
        );
        assert!(dir.path().join("it's a file-copy-2.txt").is_file());
        assert!(dir.path().join("nested dir-copy-2/inner/data.bin").is_file());

        // 3. Cut to another directory moves both and removes originals
        let target2 = dir.path().join("dest $dir");
        let req3: SftpCopyFromReq = serde_json::from_value(serde_json::json!({
            "source_server_id": "srv-1",
            "target_dir": target2.to_string_lossy(),
            "items": [
                { "path": dir.path().join("it's a file-copy-2.txt").to_string_lossy(), "name": "it's a file-copy-2.txt", "is_dir": false },
                { "path": dir.path().join("nested dir-copy-2").to_string_lossy(), "name": "nested dir-copy-2", "is_dir": true }
            ],
            "cut": true
        }))
        .unwrap();
        let plan3 = req3.into_plan("srv-1").unwrap();
        let script3 = build_same_server_copy_script(&plan3.items, plan3.cut).unwrap();
        let out3 = Command::new("bash").arg("-c").arg(&script3).output().unwrap();
        assert!(
            out3.status.success(),
            "script3 failed: {}",
            String::from_utf8_lossy(&out3.stderr)
        );
        assert!(!dir.path().join("it's a file-copy-2.txt").exists());
        assert!(!dir.path().join("nested dir-copy-2").exists());
        assert!(target2.join("it's a file-copy-2.txt").is_file());
        assert_eq!(
            fs::read_to_string(target2.join("nested dir-copy-2/inner/data.bin")).unwrap(),
            "abcdef"
        );

        // 4. Cut onto same path is a safe no-op (file preserved!)
        let req4: SftpCopyFromReq = serde_json::from_value(serde_json::json!({
            "source_server_id": "srv-1",
            "target_dir": target2.to_string_lossy(),
            "items": [
                { "path": target2.join("it's a file-copy-2.txt").to_string_lossy(), "name": "it's a file-copy-2.txt", "is_dir": false }
            ],
            "cut": true
        }))
        .unwrap();
        let plan4 = req4.into_plan("srv-1").unwrap();
        let script4 = build_same_server_copy_script(&plan4.items, plan4.cut).unwrap();
        let out4 = Command::new("bash").arg("-c").arg(&script4).output().unwrap();
        assert!(out4.status.success());
        assert!(target2.join("it's a file-copy-2.txt").is_file());
    }

    #[test]
    fn compress_and_extract_tar_gz_roundtrip_in_real_bash() {
        let dir = tempdir().unwrap();
        let src_dir = dir.path().join("src space");
        fs::create_dir_all(src_dir.join("sub dir")).unwrap();
        fs::write(src_dir.join("a'b.txt"), b"hello-tar").unwrap();
        fs::write(src_dir.join("sub dir/c.txt"), b"nested-tar").unwrap();

        let (compress_cmd, archive_path, _) = build_compress_command(
            src_dir.to_str().unwrap(),
            &["a'b.txt".into(), "sub dir".into()],
            "my archive.tar.gz",
            Some("tar.gz"),
        )
        .unwrap();
        let out = Command::new("bash")
            .arg("-c")
            .arg(&compress_cmd)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "compress failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(Path::new(&archive_path).is_file());

        let extract_target = dir.path().join("out space's");
        let (extract_cmd, resolved) =
            build_extract_command(&archive_path, Some(extract_target.to_str().unwrap())).unwrap();
        assert_eq!(resolved, normalize_remote_path(extract_target.to_str().unwrap()));
        let out2 = Command::new("bash")
            .arg("-c")
            .arg(&extract_cmd)
            .output()
            .unwrap();
        assert!(
            out2.status.success(),
            "extract failed: {}",
            String::from_utf8_lossy(&out2.stderr)
        );
        assert_eq!(
            fs::read_to_string(extract_target.join("a'b.txt")).unwrap(),
            "hello-tar"
        );
        assert_eq!(
            fs::read_to_string(extract_target.join("sub dir/c.txt")).unwrap(),
            "nested-tar"
        );
    }

    #[cfg(unix)]
    #[test]
    fn pack_local_dir_preserves_symlinks_without_following() {
        use std::os::unix::fs::symlink;

        let root = tempdir().unwrap();
        let src_dir = root.path().join("sym_pkg");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join("real.txt"), b"target-data").unwrap();
        symlink("real.txt", src_dir.join("link.txt")).unwrap();

        let archive_path = root.path().join("sym_pkg.tar.gz");
        let (folder_name, bytes) = pack_local_dir_to_tar_gz(&src_dir, &archive_path).unwrap();
        assert_eq!(folder_name, "sym_pkg");
        assert!(bytes > 0);

        let extract_dir = root.path().join("out");
        fs::create_dir_all(&extract_dir).unwrap();
        let mut archive = tar::Archive::new(GzDecoder::new(File::open(&archive_path).unwrap()));
        archive.unpack(&extract_dir).unwrap();

        let unpacked_link = extract_dir.join("sym_pkg/link.txt");
        let meta = fs::symlink_metadata(&unpacked_link).unwrap();
        assert!(meta.file_type().is_symlink());
        assert_eq!(
            fs::read_link(&unpacked_link).unwrap(),
            PathBuf::from("real.txt")
        );
    }
}
