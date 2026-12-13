use tauri_plugin_dialog::DialogExt;
use tauri_plugin_fs::FsExt as _;

fn bytes_to_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = chunk.get(1).copied().unwrap_or(0) as usize;
        let b2 = chunk.get(2).copied().unwrap_or(0) as usize;
        out.push(TABLE[b0 >> 2]);
        out.push(TABLE[((b0 & 3) << 4) | (b1 >> 4)]);
        out.push(if chunk.len() > 1 { TABLE[((b1 & 15) << 2) | (b2 >> 6)] } else { b'=' });
        out.push(if chunk.len() > 2 { TABLE[b2 & 63] } else { b'=' });
    }
    String::from_utf8(out).unwrap()
}

fn userdata_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        return app.path().app_data_dir().map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_dir = exe_path.parent().ok_or("exe has no parent directory")?;
        Ok(exe_dir.join("userdata"))
    }
}

// The webview may only touch files inside userdata/, so a script injection cannot read or
// delete arbitrary files on the user's machine.
fn sandboxed(app: &tauri::AppHandle, path: &str) -> Result<std::path::PathBuf, String> {
    use std::path::Component;
    let root = userdata_dir(app)?;
    let p = std::path::PathBuf::from(path);
    if p.components().any(|c| matches!(c, Component::ParentDir)) || !p.starts_with(&root) {
        return Err(format!("path outside userdata: {}", path));
    }
    Ok(p)
}

#[tauri::command]
fn get_userdata_dir(app: tauri::AppHandle) -> Result<String, String> {
    Ok(userdata_dir(&app)?.to_string_lossy().into_owned())
}

#[tauri::command]
fn read_text_file(app: tauri::AppHandle, path: String) -> Result<Option<String>, String> {
    let p = sandboxed(&app, &path)?;
    if !p.exists() {
        return Ok(None);
    }
    let content = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
    Ok(Some(content))
}

#[tauri::command]
fn write_text_file(app: tauri::AppHandle, path: String, content: String) -> Result<(), String> {
    let p = sandboxed(&app, &path)?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&p, content).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn export_backup(app: tauri::AppHandle, content: String) -> Result<bool, String> {
    let path = app
        .dialog()
        .file()
        .add_filter("JSON Backup", &["json"])
        .set_file_name("vg_collection_backup.json")
        .blocking_save_file();

    let Some(path) = path else { return Ok(false) };
    let p = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(p, content).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
async fn import_backup(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = app
        .dialog()
        .file()
        .add_filter("JSON Backup", &["json"])
        .blocking_pick_file();

    let Some(file_path) = path else { return Ok(None) };
    let bytes = app.fs().read(file_path).map_err(|e| e.to_string())?;
    let content = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    Ok(Some(content))
}

#[tauri::command]
async fn download_image(app: tauri::AppHandle, url: String, path: String) -> Result<String, String> {
    let parsed = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    let host_ok = matches!(parsed.host_str(), Some("cf-vanguard.com") | Some("en.cf-vanguard.com"));
    if parsed.scheme() != "https" || !host_ok {
        return Err(format!("image host not allowed: {}", url));
    }
    let target = sandboxed(&app, &path)?;
    let client = reqwest::Client::new();
    let res = client.get(&url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status()));
    }
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    let b64 = bytes_to_base64(&bytes);
    let p = target.as_path();
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(p, &b64).map_err(|e| e.to_string())?;
    Ok(b64)
}

#[tauri::command]
fn list_dir_files(app: tauri::AppHandle, path: String) -> Result<Vec<String>, String> {
    let p = sandboxed(&app, &path)?;
    if !p.exists() {
        return Ok(vec![]);
    }
    let entries = std::fs::read_dir(&p).map_err(|e| e.to_string())?;
    let files: Vec<String> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    Ok(files)
}

#[tauri::command]
fn delete_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let p = sandboxed(&app, &path)?;
    if p.exists() {
        std::fs::remove_file(&p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn get_file_mtime(app: tauri::AppHandle, path: String) -> Result<u64, String> {
    let p = sandboxed(&app, &path)?;
    let meta = std::fs::metadata(&p).map_err(|e| e.to_string())?;
    let mtime = meta.modified().map_err(|e| e.to_string())?;
    let ms = mtime
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    Ok(ms)
}

#[tauri::command]
async fn start_oauth_listener(app: tauri::AppHandle) -> Result<u16, String> {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();

    std::thread::spawn(move || {
        // Browsers may probe other paths (e.g. /favicon.ico) first; wait for the real callback.
        for _ in 0..20 {
            let Ok((mut stream, _)) = listener.accept() else { return };
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..n]);
            let path = request
                .lines()
                .next()
                .and_then(|line| line.split_whitespace().nth(1))
                .unwrap_or("")
                .to_string();

            if !path.starts_with("/callback") {
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
                continue;
            }

            let body = "<html><body style='font-family:sans-serif;text-align:center;padding:60px'>\
                <h2>✅ Authentication successful</h2>\
                <p>Return to the <strong>VG Collection</strong> app to complete sign in.</p>\
                </body></html>";
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\r\n{}",
                body.len(), body
            );
            let _ = stream.write_all(response.as_bytes());

            let url = format!("http://127.0.0.1:{}{}", port, path);

            // JS also polls this file on focus — the event can be missed while the app is backgrounded on Android.
            if let Ok(dir) = userdata_dir(&app) {
                let _ = std::fs::create_dir_all(&dir);
                let _ = std::fs::write(dir.join("pending-oauth.txt"), &url);
            }
            let _ = tauri::Emitter::emit(&app, "oauth-callback", url);
            return;
        }
    });

    Ok(port)
}

#[tauri::command]
fn read_pending_oauth(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let pending = userdata_dir(&app)?.join("pending-oauth.txt");
    if !pending.exists() { return Ok(None); }
    let url = std::fs::read_to_string(&pending).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&pending);
    Ok(Some(url))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_deep_link::init())
        .invoke_handler(tauri::generate_handler![
            get_userdata_dir,
            read_text_file,
            write_text_file,
            export_backup,
            import_backup,
            download_image,
            list_dir_files,
            delete_file,
            get_file_mtime,
            start_oauth_listener,
            read_pending_oauth,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
