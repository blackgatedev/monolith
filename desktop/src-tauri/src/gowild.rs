use crate::util::{AppResult, S};
use chrono::NaiveDate;
use reqwest::header::{ACCEPT, ACCEPT_LANGUAGE, COOKIE, LOCATION, SET_COOKIE};
use std::{sync::OnceLock, time::Duration};

const BOOKING_PAGE: &str = "https://booking.flyfrontier.com/Flight/InternalSelect";
const BOOKING_HOST: &str = "booking.flyfrontier.com";
const MAX_PAGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_REDIRECTS: usize = 4;
// Frontier sits behind bot protection that rejects non-browser clients, so present as one.
const BROWSER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

enum Attempt {
    Page(String),
    Retry(String),
    Fail(String),
}

fn client() -> AppResult<&'static reqwest::Client> {
    static CLIENT: OnceLock<AppResult<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            if rustls::crypto::CryptoProvider::get_default().is_none() {
                let _ = rustls::crypto::ring::default_provider().install_default();
            }
            reqwest::Client::builder()
                .user_agent(BROWSER_AGENT)
                .timeout(Duration::from_secs(20))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .s()
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Keeps every cookie the booking site sets (its session plus bot-protection cookies),
/// replacing earlier values with the same name, like a browser following the redirect.
fn remember_cookies(jar: &mut Vec<(String, String)>, response: &reqwest::Response) {
    for value in response.headers().get_all(SET_COOKIE) {
        let Some((name, value)) = value
            .to_str()
            .ok()
            .and_then(|text| text.split(';').next())
            .and_then(|pair| pair.split_once('='))
        else {
            continue;
        };
        let (name, value) = (name.trim().to_string(), value.trim().to_string());
        if name.is_empty() {
            continue;
        }
        match jar.iter_mut().find(|(existing, _)| *existing == name) {
            Some(slot) => slot.1 = value,
            None => jar.push((name, value)),
        }
    }
}

async fn attempt(start: &url::Url) -> Attempt {
    let Ok(client) = client() else {
        return Attempt::Fail("Could not start a secure connection.".into());
    };
    let unavailable = "Frontier did not serve the fare page. Try again or import a saved results page.";
    let mut url = start.clone();
    let mut jar: Vec<(String, String)> = Vec::new();
    for _ in 0..=MAX_REDIRECTS {
        let mut request = client
            .get(url.clone())
            .header(ACCEPT, "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
            .header(ACCEPT_LANGUAGE, "en-US,en;q=0.9");
        if !jar.is_empty() {
            let cookies = jar.iter().map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; ");
            request = request.header(COOKIE, cookies);
        }
        let mut response = match request.send().await {
            Ok(response) => response,
            Err(_) => return Attempt::Retry("Could not reach Frontier. Try again in a moment.".into()),
        };
        remember_cookies(&mut jar, &response);
        let status = response.status();
        if status.is_redirection() {
            // InternalSelect creates a booking and redirects to its results. Follow only
            // redirects that stay on the booking site.
            let next = response
                .headers()
                .get(LOCATION)
                .and_then(|location| location.to_str().ok())
                .and_then(|location| url.join(location).ok());
            match next {
                Some(next) if next.scheme() == "https" && next.host_str() == Some(BOOKING_HOST) => {
                    url = next;
                    continue;
                }
                _ => return Attempt::Fail(unavailable.into()),
            }
        }
        match status.as_u16() {
            // Frontier's per-IP throttle (an empty 406) lasts minutes; retrying within
            // seconds only extends it, so hand it straight back and let the scan cool down.
            403 | 406 | 429 => {
                return Attempt::Fail("Frontier is limiting requests. Wait a minute before trying again.".into())
            }
            500..=599 => return Attempt::Retry(unavailable.into()),
            _ if !status.is_success() => return Attempt::Fail(unavailable.into()),
            _ => {}
        }
        let mut page = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => {
                    if page.len() + chunk.len() > MAX_PAGE_BYTES {
                        return Attempt::Fail("Frontier’s response was too large to read.".into());
                    }
                    page.extend_from_slice(&chunk);
                }
                Ok(None) => break,
                Err(_) => return Attempt::Retry("Could not read Frontier’s response.".into()),
            }
        }
        return match String::from_utf8(page) {
            Ok(page) => Attempt::Page(page),
            Err(_) => Attempt::Fail("Could not read Frontier’s booking page.".into()),
        };
    }
    Attempt::Fail(unavailable.into())
}

#[tauri::command]
pub async fn gowild_booking_page(
    origin: String,
    destination: String,
    date: String,
) -> AppResult<String> {
    if ![&origin, &destination]
        .iter()
        .all(|code| code.len() == 3 && code.bytes().all(|b| b.is_ascii_uppercase()))
        || origin == destination
    {
        return Err("Enter two different three-letter airport codes.".into());
    }
    let date = NaiveDate::parse_from_str(&date, "%Y-%m-%d")
        .map_err(|_| "Enter a valid departure date.".to_string())?;
    let mut url = url::Url::parse(BOOKING_PAGE).s()?;
    url.query_pairs_mut()
        .append_pair("o1", &origin)
        .append_pair("d1", &destination)
        .append_pair("dd1", &date.format("%b %d, %Y").to_string())
        .append_pair("ADT", "1")
        .append_pair("mon", "true")
        .append_pair("promo", "");
    // Retry network hiccups and 5xx briefly; throttling fails fast (see attempt()).
    let mut last = String::new();
    for (index, wait) in [0u64, 2, 4].into_iter().enumerate() {
        if index > 0 {
            tokio::time::sleep(Duration::from_secs(wait)).await;
        }
        match attempt(&url).await {
            Attempt::Page(page) => return Ok(page),
            Attempt::Fail(message) => return Err(message),
            Attempt::Retry(message) => last = message,
        }
    }
    Err(last)
}
