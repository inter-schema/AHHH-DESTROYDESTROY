//! Zero-dependency Rust HTTP/1.1 backend server for Pelican Chaos Overdrive.
//! Serves:
//!   GET  /api/chaos/health
//!   POST /api/chaos/sync
//!   POST /api/chaos/reset

mod chaos_core;

use chaos_core::{ChaosCore, ChaosEventInput, ChaosSyncRequest, ChaosSyncResponse};
use std::collections::HashMap;
use std::env;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 4);
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out
}

fn response_to_json(resp: &ChaosSyncResponse) -> String {
    let banner_json = match &resp.latest_banner {
        Some(b) => format!("\"{}\"", json_escape(b)),
        None => "null".to_string(),
    };
    format!(
        "{{\"sessionId\":\"{}\",\"chaosEnabled\":{},\"stage\":{},\"stageLabel\":\"{}\",\"combo\":{},\"maxCombo\":{},\"score\":{},\"fever\":{:.2},\"comboTimerSec\":{:.2},\"multiplier\":{},\"treesSmashed\":{},\"propsSmashed\":{},\"waymosSmashed\":{},\"slams\":{},\"lasersFired\":{},\"stanOrbits\":{},\"latestBanner\":{}}}",
        json_escape(&resp.session_id),
        resp.chaos_enabled,
        resp.stage,
        json_escape(&resp.stage_label),
        resp.combo,
        resp.max_combo,
        resp.score,
        resp.fever,
        resp.combo_timer_sec,
        resp.multiplier,
        resp.trees_smashed,
        resp.props_smashed,
        resp.waymos_smashed,
        resp.slams,
        resp.lasers_fired,
        resp.stan_orbits,
        banner_json
    )
}

fn extract_json_str(src: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let idx = src.find(&needle)?;
    let rest = &src[idx + needle.len()..];
    let colon = rest.find(':')?;
    let after_colon = rest[colon + 1..].trim_start();
    if !after_colon.starts_with('"') {
        return None;
    }
    let mut out = String::new();
    let mut escaped = false;
    for ch in after_colon[1..].chars() {
        if escaped {
            out.push(ch);
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '"' {
            return Some(out);
        } else {
            out.push(ch);
        }
    }
    None
}

fn extract_json_bool(src: &str, key: &str) -> Option<bool> {
    let needle = format!("\"{}\"", key);
    let idx = src.find(&needle)?;
    let rest = &src[idx + needle.len()..];
    let colon = rest.find(':')?;
    let val = rest[colon + 1..].trim_start();
    if val.starts_with("true") {
        Some(true)
    } else if val.starts_with("false") {
        Some(false)
    } else {
        None
    }
}

fn extract_json_f64(src: &str, key: &str) -> Option<f64> {
    let needle = format!("\"{}\"", key);
    let idx = src.find(&needle)?;
    let rest = &src[idx + needle.len()..];
    let colon = rest.find(':')?;
    let val = rest[colon + 1..].trim_start();
    let end = val
        .find(|c: char| !c.is_ascii_digit() && c != '.' && c != '-' && c != '+')
        .unwrap_or(val.len());
    val[..end].parse::<f64>().ok()
}

fn extract_events(src: &str) -> Vec<ChaosEventInput> {
    let mut out = Vec::new();
    let Some(ev_key) = src.find("\"events\"") else {
        return out;
    };
    let Some(arr_start) = src[ev_key..].find('[') else {
        return out;
    };
    let slice = &src[ev_key + arr_start + 1..];
    let Some(arr_end) = slice.find(']') else {
        return out;
    };
    let arr_body = &slice[..arr_end];
    let mut depth = 0usize;
    let mut obj_start = None;
    for (i, ch) in arr_body.char_indices() {
        match ch {
            '{' => {
                if depth == 0 {
                    obj_start = Some(i);
                }
                depth += 1;
            }
            '}' => {
                if depth > 0 {
                    depth -= 1;
                    if depth == 0 {
                        if let Some(st) = obj_start {
                            let obj = &arr_body[st..=i];
                            out.push(ChaosEventInput {
                                kind: extract_json_str(obj, "kind").unwrap_or_default(),
                                target_kind: extract_json_str(obj, "targetKind").unwrap_or_default(),
                                count: extract_json_f64(obj, "count").unwrap_or(1.0).max(1.0) as u32,
                                speed_mps: extract_json_f64(obj, "speedMps").unwrap_or(0.0),
                                over_water: extract_json_bool(obj, "overWater").unwrap_or(false),
                                stan_mounted: extract_json_bool(obj, "stanMounted").unwrap_or(false),
                                espresso_active: extract_json_bool(obj, "espressoActive").unwrap_or(false),
                            });
                            obj_start = None;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn parse_sync_request(body: &str) -> ChaosSyncRequest {
    ChaosSyncRequest {
        session_id: extract_json_str(body, "sessionId").unwrap_or_else(|| "default".to_string()),
        chaos_enabled: extract_json_bool(body, "chaosEnabled").unwrap_or(true),
        dt_sec: extract_json_f64(body, "dtSec").unwrap_or(1.0 / 60.0),
        speed_mps: extract_json_f64(body, "speedMps").unwrap_or(0.0),
        over_water: extract_json_bool(body, "overWater").unwrap_or(false),
        stan_mounted: extract_json_bool(body, "stanMounted").unwrap_or(false),
        espresso_active: extract_json_bool(body, "espressoActive").unwrap_or(false),
        events: extract_events(body),
    }
}

fn write_http_response(mut stream: TcpStream, status: &str, json_body: &str) {
    let resp = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status,
        json_body.len(),
        json_body
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn handle_client(stream: TcpStream, store: Arc<Mutex<HashMap<String, ChaosCore>>>) {
    let mut reader = BufReader::new(stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
        return;
    }
    let parts: Vec<&str> = request_line.trim().split_whitespace().collect();
    if parts.len() < 2 {
        return;
    }
    let method = parts[0];
    let path = parts[1].split('?').next().unwrap_or(parts[1]);

    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }

    let mut body = String::new();
    if content_length > 0 && content_length < 1_048_576 {
        let mut buf = vec![0u8; content_length];
        if reader.read_exact(&mut buf).is_ok() {
            body = String::from_utf8_lossy(&buf).into_owned();
        }
    }

    let stream = reader.into_inner();
    if method == "OPTIONS" {
        write_http_response(stream, "200 OK", "{\"ok\":true}");
        return;
    }

    match (method, path) {
        ("GET", "/api/chaos/health") => {
            write_http_response(
                stream,
                "200 OK",
                "{\"status\":\"ok\",\"engine\":\"rust-chaos-core\",\"version\":\"0.1.0\"}",
            );
        }
        ("POST", "/api/chaos/sync") => {
            let req = parse_sync_request(&body);
            let mut map = store.lock().expect("chaos store lock");
            let entry = map
                .entry(req.session_id.clone())
                .or_insert_with(|| ChaosCore::new(req.session_id.clone()));
            let resp = entry.sync(&req);
            write_http_response(stream, "200 OK", &response_to_json(&resp));
        }
        ("POST", "/api/chaos/reset") => {
            let sid = extract_json_str(&body, "sessionId").unwrap_or_else(|| "default".to_string());
            let mut map = store.lock().expect("chaos store lock");
            let entry = map
                .entry(sid.clone())
                .or_insert_with(|| ChaosCore::new(sid));
            let resp = entry.reset();
            write_http_response(stream, "200 OK", &response_to_json(&resp));
        }
        _ => {
            write_http_response(stream, "404 Not Found", "{\"error\":\"not_found\"}");
        }
    }
}

fn main() {
    let port = env::var("CHAOS_PORT").unwrap_or_else(|_| "3001".to_string());
    let addr = format!("127.0.0.1:{}", port);
    let listener = TcpListener::bind(&addr).expect("bind chaos http server");
    let store: Arc<Mutex<HashMap<String, ChaosCore>>> = Arc::new(Mutex::new(HashMap::new()));

    for incoming in listener.incoming() {
        if let Ok(stream) = incoming {
            let store_ref = Arc::clone(&store);
            thread::spawn(move || handle_client(stream, store_ref));
        }
    }
}
