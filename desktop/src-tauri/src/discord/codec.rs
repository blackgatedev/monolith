//! Decoding the official client's gateway frames as observed over CDP (`Network.webSocketFrameReceived`).
//!
//! The web client opens `wss://gateway.discord.gg/?encoding=json&v=9&compress=zlib-stream` (or
//! `compress=zstd-stream`). Either way the socket carries ONE compression context for its whole lifetime;
//! every message is flushed, so feeding each binary frame in order to a persistent decoder yields complete
//! JSON messages. One [`Inflater`] per observed socket (keyed by the CDP requestId).

/// What the observed socket's URL says about its framing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Compress {
    None,
    ZlibStream,
    ZstdStream,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SocketKind {
    pub compress: Compress,
    /// `false` for `encoding=etf` (not decoded; the web client uses json).
    pub json: bool,
}

/// `Some` only for Discord's main gateway (not voice/RTC sockets, not anything else).
pub fn gateway_socket(url: &str) -> Option<SocketKind> {
    let u = url::Url::parse(url).ok()?;
    if u.scheme() != "wss" {
        return None;
    }
    let h = u.host_str()?.to_ascii_lowercase();
    if !(h == "gateway.discord.gg" || (h.ends_with(".discord.gg") && h.starts_with("gateway"))) {
        return None;
    }
    let mut kind = SocketKind { compress: Compress::None, json: true };
    for (k, v) in u.query_pairs() {
        match (k.as_ref(), v.as_ref()) {
            ("compress", "zlib-stream") => kind.compress = Compress::ZlibStream,
            ("compress", "zstd-stream") => kind.compress = Compress::ZstdStream,
            ("encoding", e) => kind.json = e == "json",
            _ => {}
        }
    }
    Some(kind)
}

pub const MAX_MESSAGE: usize = 64 * 1024 * 1024;

pub enum Inflater {
    None,
    Zlib { z: Box<flate2::Decompress>, buf: Vec<u8> },
    Zstd(Box<zstd::stream::raw::Decoder<'static>>),
}

impl Inflater {
    pub fn new(c: Compress) -> Result<Inflater, String> {
        Ok(match c {
            Compress::None => Inflater::None,
            Compress::ZlibStream => Inflater::Zlib { z: Box::new(flate2::Decompress::new(true)), buf: Vec::new() },
            Compress::ZstdStream => Inflater::Zstd(Box::new(zstd::stream::raw::Decoder::new().map_err(|e| e.to_string())?)),
        })
    }

    /// Feed one binary frame (in order). Returns a decoded message once complete.
    pub fn push(&mut self, data: &[u8]) -> Result<Option<String>, String> {
        match self {
            Inflater::None => String::from_utf8(data.to_vec()).map(Some).map_err(|e| e.to_string()),
            Inflater::Zlib { z, buf } => {
                buf.extend_from_slice(data);
                if buf.len() > MAX_MESSAGE {
                    buf.clear();
                    return Err("gateway message too large".into());
                }
                // Each zlib-stream message ends with the Z_SYNC_FLUSH marker.
                if !buf.ends_with(&[0, 0, 0xff, 0xff]) {
                    return Ok(None);
                }
                let input = std::mem::take(buf);
                let mut out: Vec<u8> = Vec::with_capacity(input.len() * 6 + 1024);
                let mut pos = 0usize;
                loop {
                    if out.capacity() - out.len() < 32 * 1024 {
                        out.reserve(64 * 1024);
                    }
                    let before = z.total_in();
                    let st = z.decompress_vec(&input[pos..], &mut out, flate2::FlushDecompress::Sync).map_err(|e| e.to_string())?;
                    pos += (z.total_in() - before) as usize;
                    if out.len() > MAX_MESSAGE {
                        return Err("gateway message too large".into());
                    }
                    if st == flate2::Status::StreamEnd || (pos >= input.len() && out.capacity() > out.len()) {
                        break;
                    }
                }
                String::from_utf8(out).map(Some).map_err(|e| e.to_string())
            }
            Inflater::Zstd(d) => {
                use zstd::stream::raw::Operation;
                let mut out = Vec::with_capacity(data.len() * 6 + 1024);
                let mut scratch = vec![0u8; 64 * 1024];
                let mut pos = 0usize;
                loop {
                    let st = d.run_on_buffers(&data[pos..], &mut scratch).map_err(|e| e.to_string())?;
                    pos += st.bytes_read;
                    out.extend_from_slice(&scratch[..st.bytes_written]);
                    if out.len() > MAX_MESSAGE {
                        return Err("gateway message too large".into());
                    }
                    if pos >= data.len() && st.bytes_written < scratch.len() {
                        break;
                    }
                }
                if out.is_empty() {
                    return Ok(None);
                }
                String::from_utf8(out).map(Some).map_err(|e| e.to_string())
            }
        }
    }
}

/// Standard / url-safe base64, padding optional (CDP binary frames, settings proto).
pub fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for b in s.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            b'\r' | b'\n' => continue,
            _ => return None,
        } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn messages() -> Vec<String> {
        vec![
            r#"{"op":10,"d":{"heartbeat_interval":41250}}"#.to_string(),
            format!(r#"{{"op":0,"t":"READY","s":1,"d":{{"x":"{}"}}}}"#, "y".repeat(300_000)),
            r#"{"op":11}"#.to_string(),
        ]
    }

    #[test]
    fn socket_detection() {
        let k = gateway_socket("wss://gateway.discord.gg/?encoding=json&v=9&compress=zlib-stream").unwrap();
        assert_eq!(k, SocketKind { compress: Compress::ZlibStream, json: true });
        let k = gateway_socket("wss://gateway-us-east1-b.discord.gg/?encoding=json&v=9&compress=zstd-stream").unwrap();
        assert_eq!(k.compress, Compress::ZstdStream);
        assert!(!gateway_socket("wss://gateway.discord.gg/?encoding=etf&v=9").unwrap().json);
        for bad in ["wss://example-voice.discord.media/?v=8", "wss://evil.com/?compress=zlib-stream", "https://gateway.discord.gg/", "wss://remote-auth-gateway.discord.gg/?v=2"] {
            assert!(gateway_socket(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn zlib_stream_split_frames() {
        let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        let mut inf = Inflater::new(Compress::ZlibStream).unwrap();
        for msg in messages() {
            enc.write_all(msg.as_bytes()).unwrap();
            enc.flush().unwrap();
            let data = std::mem::take(enc.get_mut());
            assert!(data.ends_with(&[0, 0, 0xff, 0xff]));
            let (a, b) = data.split_at(data.len() / 2);
            assert_eq!(inf.push(a).unwrap(), None, "half a message yields nothing");
            assert_eq!(inf.push(b).unwrap().as_deref(), Some(msg.as_str()));
        }
    }

    #[test]
    fn zstd_stream_context_persists() {
        use zstd::stream::raw::{Encoder, Operation, OutBuffer};
        let mut enc = Encoder::new(3).unwrap();
        let mut inf = Inflater::new(Compress::ZstdStream).unwrap();
        for msg in messages() {
            let mut frame = Vec::new();
            let mut scratch = vec![0u8; 1 << 20];
            let st = enc.run_on_buffers(msg.as_bytes(), &mut scratch).unwrap();
            assert_eq!(st.bytes_read, msg.len());
            frame.extend_from_slice(&scratch[..st.bytes_written]);
            loop {
                let mut out = OutBuffer::around(&mut scratch[..]);
                let left = enc.flush(&mut out).unwrap();
                let n = out.pos();
                frame.extend_from_slice(&scratch[..n]);
                if left == 0 {
                    break;
                }
            }
            assert_eq!(inf.push(&frame).unwrap().as_deref(), Some(msg.as_str()));
        }
    }

    #[test]
    fn plain_and_b64() {
        assert_eq!(Inflater::new(Compress::None).unwrap().push(b"{}").unwrap().as_deref(), Some("{}"));
        assert_eq!(b64_decode("Zm9vYmFy").unwrap(), b"foobar");
        assert_eq!(b64_decode("Zm9vYg==").unwrap(), b"foob");
        assert!(b64_decode("a b").is_none());
    }
}
