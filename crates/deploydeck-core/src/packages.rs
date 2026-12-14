use chrono::{DateTime, Local};
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalPackageItem {
    pub filename: String,
    pub project_id: String,
    pub version: String,
    pub size_bytes: u64,
    pub has_sha256: bool,
    pub modified_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalPackagesList {
    pub dir: String,
    pub total_count: usize,
    pub total_bytes: u64,
    pub items: Vec<LocalPackageItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackageDeleteResult {
    pub ok: bool,
    pub deleted: Vec<String>,
    pub freed_bytes: u64,
}

pub fn compute_sha256(path: &Path) -> CoreResult<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// 将构建产物目录或单文件打包为与 pkctl 完全兼容的 .tar.gz + .sha256（含 release.meta + payload/）
pub fn archive_path(
    packages_dir: &Path,
    package_stem: &str,
    source_path: &Path,
    meta_content: Option<&str>,
) -> CoreResult<(PathBuf, PathBuf, String)> {
    fs::create_dir_all(packages_dir)?;
    let meta = fs::metadata(source_path).map_err(|e| {
        CoreError::BadRequest(format!("构建产物路径不存在 ({}): {e}", source_path.display()))
    })?;

    let tarball_path = packages_dir.join(format!("{package_stem}.tar.gz"));
    let sha_path = packages_dir.join(format!("{package_stem}.tar.gz.sha256"));

    {
        let out_file = File::create(&tarball_path)?;
        let enc = GzEncoder::new(out_file, Compression::default());
        let mut tar = tar::Builder::new(enc);

        if let Some(meta_txt) = meta_content {
            let bytes = meta_txt.as_bytes();
            let mut header = tar::Header::new_gnu();
            header.set_size(bytes.len() as u64);
            header.set_mode(0o644);
            header.set_mtime(chrono::Utc::now().timestamp() as u64);
            header.set_cksum();
            tar.append_data(&mut header, "release.meta", bytes)?;
        }

        if meta.is_dir() {
            for entry in WalkDir::new(source_path) {
                let entry = entry.map_err(|e| CoreError::Io(io::Error::other(e.to_string())))?;
                let path = entry.path();
                let rel = path
                    .strip_prefix(source_path)
                    .map_err(|e| CoreError::Internal(e.to_string()))?;
                let arc_path = if rel.as_os_str().is_empty() {
                    PathBuf::from("payload")
                } else {
                    Path::new("payload").join(rel)
                };
                if entry.file_type().is_dir() {
                    tar.append_dir(&arc_path, path)?;
                } else if entry.file_type().is_file() {
                    tar.append_path_with_name(path, &arc_path)?;
                }
            }
        } else {
            let fname = source_path
                .file_name()
                .ok_or_else(|| CoreError::BadRequest("无效产物文件名".into()))?;
            tar.append_path_with_name(source_path, Path::new("payload").join(fname))?;
        }

        let enc = tar.into_inner()?;
        enc.finish()?;
    }

    let digest = compute_sha256(&tarball_path)?;
    let filename = tarball_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("package.tar.gz");
    fs::write(&sha_path, format!("{digest}  {filename}\n"))?;
    Ok((tarball_path, sha_path, digest))
}

fn parse_filename(filename: &str, known_ids_desc: &[String]) -> (String, String) {
    let stem = filename.strip_suffix(".tar.gz").unwrap_or(filename);
    for pid in known_ids_desc {
        let prefix = format!("{pid}-");
        if let Some(ver) = stem.strip_prefix(&prefix) {
            return (pid.clone(), ver.to_string());
        }
    }
    if let Some(idx) = stem.rfind('-') {
        if let Some(prev) = stem[..idx].rfind('-') {
            if stem[prev + 1..].len() >= 13 {
                return (stem[..prev].to_string(), stem[prev + 1..].to_string());
            }
        }
        return (stem[..idx].to_string(), stem[idx + 1..].to_string());
    }
    (stem.to_string(), String::new())
}

pub fn list_packages(
    packages_dir: &Path,
    project_filter: Option<&str>,
    known_ids: &[String],
) -> CoreResult<LocalPackagesList> {
    let mut res = LocalPackagesList {
        dir: packages_dir.to_string_lossy().to_string(),
        total_count: 0,
        total_bytes: 0,
        items: vec![],
    };
    if !packages_dir.exists() {
        return Ok(res);
    }

    let mut sorted_ids = known_ids.to_vec();
    sorted_ids.sort_by(|a, b| b.len().cmp(&a.len()));

    let mut rows: Vec<(std::time::SystemTime, LocalPackageItem)> = Vec::new();
    for entry in fs::read_dir(packages_dir)? {
        let entry = entry?;
        let fname = entry.file_name().to_string_lossy().to_string();
        if !fname.ends_with(".tar.gz") {
            continue;
        }
        let meta = entry.metadata()?;
        if !meta.is_file() {
            continue;
        }
        let (pid, ver) = parse_filename(&fname, &sorted_ids);
        if let Some(filter) = project_filter.filter(|f| !f.is_empty()) {
            if pid != filter {
                continue;
            }
        }
        let mut size = meta.len();
        let sha_path = packages_dir.join(format!("{fname}.sha256"));
        let has_sha = if let Ok(sm) = fs::metadata(&sha_path) {
            if sm.is_file() {
                size += sm.len();
                true
            } else {
                false
            }
        } else {
            false
        };
        let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        let dt: DateTime<Local> = mtime.into();
        rows.push((
            mtime,
            LocalPackageItem {
                filename: fname,
                project_id: pid,
                version: ver,
                size_bytes: size,
                has_sha256: has_sha,
                modified_at: dt.format("%Y-%m-%d %H:%M:%S").to_string(),
            },
        ));
    }

    rows.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, item) in rows {
        res.total_bytes += item.size_bytes;
        res.items.push(item);
    }
    res.total_count = res.items.len();
    Ok(res)
}

pub fn delete_packages(packages_dir: &Path, filenames: &[String]) -> CoreResult<PackageDeleteResult> {
    let mut deleted = Vec::new();
    let mut freed = 0u64;
    for raw in filenames {
        let name = Path::new(raw.trim())
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        if name.is_empty() || !name.ends_with(".tar.gz") || name.contains("..") {
            return Err(CoreError::BadRequest(format!("非法离线包文件名: {raw:?}")));
        }
        let full = packages_dir.join(name);
        if let Ok(m) = fs::metadata(&full) {
            if m.is_file() {
                freed += m.len();
                fs::remove_file(&full)?;
                deleted.push(name.to_string());
            }
        }
        let sha = packages_dir.join(format!("{name}.sha256"));
        if let Ok(m) = fs::metadata(&sha) {
            if m.is_file() {
                freed += m.len();
                let _ = fs::remove_file(&sha);
            }
        }
    }
    Ok(PackageDeleteResult {
        ok: true,
        deleted,
        freed_bytes: freed,
    })
}

pub fn prune_packages(
    packages_dir: &Path,
    keep: usize,
    project_filter: Option<&str>,
    known_ids: &[String],
) -> CoreResult<PackageDeleteResult> {
    let list = list_packages(packages_dir, project_filter, known_ids)?;
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut to_delete = Vec::new();
    for item in list.items {
        let c = counts.entry(item.project_id.clone()).or_insert(0);
        *c += 1;
        if *c > keep {
            to_delete.push(item.filename);
        }
    }
    delete_packages(packages_dir, &to_delete)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn archive_list_and_prune() {
        let tmp = tempdir().unwrap();
        let src = tmp.path().join("dist");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("index.html"), "<h1>DeployDeck</h1>").unwrap();

        let pkg_dir = tmp.path().join("packages");
        let (tar1, sha1, dig1) =
            archive_path(&pkg_dir, "demo-ui-20261214-100001", &src, Some("VERSION=1\n")).unwrap();
        assert!(tar1.is_file());
        assert!(sha1.is_file());
        assert_eq!(dig1.len(), 64);

        std::thread::sleep(std::time::Duration::from_millis(20));
        let _ =
            archive_path(&pkg_dir, "demo-ui-20261214-100002", &src, Some("VERSION=2\n")).unwrap();

        let listed = list_packages(&pkg_dir, None, &["demo-ui".into()]).unwrap();
        assert_eq!(listed.total_count, 2);
        assert_eq!(listed.items[0].project_id, "demo-ui");

        let pruned = prune_packages(&pkg_dir, 1, None, &["demo-ui".into()]).unwrap();
        assert_eq!(pruned.deleted.len(), 1);
    }
}
