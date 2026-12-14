use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

use crate::error::{CoreError, CoreResult};

const ENC_PREFIX: &str = "enc:v1:";

/// 基于 AES-256-GCM 的本地密钥与凭据保险库
#[derive(Clone)]
pub struct Vault {
    key: [u8; 32],
}

impl Vault {
    pub fn open(data_dir: &Path) -> CoreResult<Self> {
        if let Ok(env_key) = std::env::var("DEPLOYDECK_MASTER_KEY") {
            let trimmed = env_key.trim();
            if !trimmed.is_empty() {
                let mut hasher = Sha256::new();
                hasher.update(trimmed.as_bytes());
                let digest = hasher.finalize();
                let mut key = [0u8; 32];
                key.copy_from_slice(&digest);
                return Ok(Self { key });
            }
        }

        fs::create_dir_all(data_dir)?;
        let key_path = data_dir.join(".master.key");
        if let Ok(raw) = fs::read_to_string(&key_path) {
            if let Ok(bytes) = hex::decode(raw.trim()) {
                if bytes.len() == 32 {
                    let mut key = [0u8; 32];
                    key.copy_from_slice(&bytes);
                    return Ok(Self { key });
                }
            }
        }

        let mut key = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut key);
        let encoded = format!("{}\n", hex::encode(key));
        fs::write(&key_path, encoded)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
        }
        Ok(Self { key })
    }

    pub fn encrypt(&self, plaintext: &str) -> CoreResult<String> {
        if plaintext.is_empty() {
            return Ok(String::new());
        }
        if plaintext.starts_with(ENC_PREFIX) {
            return Ok(plaintext.to_string());
        }
        let cipher = Aes256Gcm::new_from_slice(&self.key)
            .map_err(|e| CoreError::Internal(format!("cipher init: {e}")))?;
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ciphertext = cipher
            .encrypt(nonce, plaintext.as_bytes())
            .map_err(|e| CoreError::Internal(format!("encrypt failed: {e}")))?;

        let mut combined = Vec::with_capacity(12 + ciphertext.len());
        combined.extend_from_slice(&nonce_bytes);
        combined.extend_from_slice(&ciphertext);
        Ok(format!("{ENC_PREFIX}{}", B64.encode(combined)))
    }

    pub fn decrypt(&self, value: &str) -> CoreResult<String> {
        if value.is_empty() {
            return Ok(String::new());
        }
        if !value.starts_with(ENC_PREFIX) {
            return Ok(value.to_string());
        }
        let raw = B64
            .decode(value.trim_start_matches(ENC_PREFIX))
            .map_err(|e| CoreError::Internal(format!("base64 decode: {e}")))?;
        if raw.len() < 13 {
            return Err(CoreError::Internal("ciphertext too short".into()));
        }
        let cipher = Aes256Gcm::new_from_slice(&self.key)
            .map_err(|e| CoreError::Internal(format!("cipher init: {e}")))?;
        let nonce = Nonce::from_slice(&raw[..12]);
        let plain = cipher
            .decrypt(nonce, &raw[12..])
            .map_err(|e| CoreError::Internal(format!("decrypt failed: {e}")))?;
        String::from_utf8(plain).map_err(|e| CoreError::Internal(format!("utf8 decode: {e}")))
    }
}

pub fn generate_token(bytes_len: usize) -> String {
    let mut buf = vec![0u8; bytes_len.max(16)];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn round_trip_encrypt_decrypt() {
        let dir = tempdir().unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        let secret = "SuperSecret!@#2026";
        let enc = vault.encrypt(secret).unwrap();
        assert!(enc.starts_with(ENC_PREFIX));
        assert_ne!(enc, secret);

        // Re-open using persisted master key
        let vault2 = Vault::open(dir.path()).unwrap();
        let dec = vault2.decrypt(&enc).unwrap();
        assert_eq!(dec, secret);
    }
}
