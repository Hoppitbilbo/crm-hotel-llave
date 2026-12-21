//! Cifrado AES-256-GCM para datos sensibles (registro de huéspedes, claves de streaming).
//! La clave vive fuera de la base: variable LLAVE_KEY (64 hex) o archivo llave.key.

use aes_gcm::{
    aead::{Aead, KeyInit, OsRng},
    AeadCore, Aes256Gcm,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};

pub struct Key(Aes256Gcm);

impl Key {
    pub fn load_or_create(path: &str) -> Self {
        let hexkey = std::env::var("LLAVE_KEY").ok().or_else(|| std::fs::read_to_string(path).ok());
        let bytes = match hexkey.and_then(|h| hex::decode(h.trim()).ok()).filter(|b| b.len() == 32) {
            Some(b) => b,
            None => {
                let k = Aes256Gcm::generate_key(OsRng);
                std::fs::write(path, hex::encode(k)).expect("no se pudo guardar la clave");
                println!("Clave de cifrado nueva guardada en {path}: haz copia de seguridad.");
                k.to_vec()
            }
        };
        Key(Aes256Gcm::new_from_slice(&bytes).unwrap())
    }

    pub fn encrypt(&self, plain: &str) -> String {
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let ct = self.0.encrypt(&nonce, plain.as_bytes()).expect("cifrado");
        let mut out = nonce.to_vec();
        out.extend(ct);
        B64.encode(out)
    }

    pub fn decrypt(&self, enc: &str) -> Option<String> {
        let raw = B64.decode(enc).ok()?;
        if raw.len() < 13 {
            return None;
        }
        let (n, ct) = raw.split_at(12);
        let pt = self.0.decrypt(n.into(), ct).ok()?;
        String::from_utf8(pt).ok()
    }
}
