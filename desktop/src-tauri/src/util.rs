use std::fmt::Display;
use std::time::{SystemTime, UNIX_EPOCH};

/// Command results are `Result<T, String>` so errors arrive in JS as plain strings.
pub type AppResult<T> = Result<T, String>;

/// `.s()` converts any displayable error into the `String` error used by commands.
pub trait S<T> {
    fn s(self) -> AppResult<T>;
}

impl<T, E: Display> S<T> for Result<T, E> {
    fn s(self) -> AppResult<T> {
        self.map_err(|e| e.to_string())
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn new_id() -> String {
    nanoid::nanoid!()
}

/// Random URL-safe token (used for the MCP bearer token).
pub fn random_token(len: usize) -> String {
    use rand::Rng;
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut rng = rand::thread_rng();
    (0..len).map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char).collect()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}
